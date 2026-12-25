import { usePaymentMethodSettings } from '../../utils/use-payment-method-settings';
import {
  configuredAccountLabel,
  isFinancialAccountOpen,
} from '../../../shared/payment-method-settings';
import { formatStoreExecutionTime } from '../../utils/store-time-display';
import { useEffect, useState } from 'react';

import {
  canResolveCashShiftVariance,
  getCashShiftVarianceKindLabel,
  getCashShiftVarianceResolutionLabel,
  getCashShiftVarianceStageLabel,
  getCashShiftVarianceStatusLabel,
} from '../../utils/cash-shifts';
import ShiftHistorySection from './ShiftHistorySection';
import CashDrawerHistorySection from './CashDrawerHistorySection';
import { useAuthStore } from '../../store/auth.store';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import { formatMoney } from '../../../shared/money';

type CashShift = {
  id: number;

  status: 'open' | 'closed';

  opened_by: number;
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

  closed_by?: number | null;
  closed_by_name?: string | null;
  closed_at?: string | null;
};

type CashShiftVariance = {
  id: number;

  shift_id: number;

  stage: 'opening' | 'closing';

  kind: 'shortage' | 'surplus';

  amount: number;

  status: 'pending' | 'resolved';

  resolution_type:
    'approved' | 'rejected' | 'corrected' | 'explained' | 'other' | null;

  resolution_notes: string | null;

  resolved_by: number | null;

  resolved_by_name?: string | null;

  resolved_at: string | null;

  created_at: string;

  shift_status: 'open' | 'closed';

  opened_by: number;

  opened_by_name?: string | null;

  shift_opened_at: string;

  shift_closed_at: string | null;
};

type VarianceStatusFilter = 'all' | 'pending' | 'resolved';

type ResolutionType =
  'approved' | 'rejected' | 'corrected' | 'explained' | 'other';

const VARIANCE_REVERSAL_ACCOUNT_OPTIONS = [
  { value: 'store_safe', label: 'الخزنة الآمنة' },
  { value: 'owner_cash', label: 'كاش مع المالك' },
  { value: 'owner_bank', label: 'حساب بنك / فيزا المالك' },
  { value: 'owner_vodafone', label: 'فودافون كاش المالك' },
  { value: 'fawry_machine', label: 'ماكينة فوري' },
];

type ShiftUserOption = {
  id: number;
  name: string;
  role: string;
};

export default function ShiftManagementPage() {
  const paymentCatalog = usePaymentMethodSettings();
  const currentUser = useAuthStore((s) => s.user);

  const isAdmin = currentUser?.role === 'admin';
  const [openShift, setOpenShift] = useState<CashShift | null>(null);

  const [variances, setVariances] = useState<CashShiftVariance[]>([]);

  const [shiftUsers, setShiftUsers] = useState<ShiftUserOption[]>([]);

  const [variancePage, setVariancePage] = useState(1);

  const [varianceUserId, setVarianceUserId] = useState('');

  const [varianceDateFrom, setVarianceDateFrom] = useState('');

  const [varianceDateTo, setVarianceDateTo] = useState('');

  const [statusFilter, setStatusFilter] =
    useState<VarianceStatusFilter>('pending');

  const [pendingCount, setPendingCount] = useState(0);

  const [total, setTotal] = useState(0);

  const [loading, setLoading] = useState(false);

  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [resolveTarget, setResolveTarget] = useState<CashShiftVariance | null>(
    null,
  );

  const [resolutionType, setResolutionType] =
    useState<ResolutionType>('explained');

  const [resolutionNotes, setResolutionNotes] = useState('');
  const [reversalAccount, setReversalAccount] = useState('store_safe');
  const [correctedOpeningAmount, setCorrectedOpeningAmount] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  const [resolving, setResolving] = useState(false);

  function showMessage(
    type: 'success' | 'error',

    text: string,

    duration = 2200,
  ) {
    setMessage({
      type,
      text,
    });

    window.setTimeout(() => {
      setMessage(null);
    }, duration);
  }

  async function loadData(filter = statusFilter, page = variancePage) {
    setLoading(true);

    const safePage = Math.max(1, Number(page || 1));

    try {
      const [currentShift, varianceResult] = await Promise.all([
        window.api.getOpenCashShift(),

        window.api.listCashShiftVariances({
          status: filter,

          user_id: varianceUserId ? Number(varianceUserId) : undefined,

          date_from: varianceDateFrom || undefined,

          date_to: varianceDateTo || undefined,

          limit: SYSTEM_PAGE_SIZE,

          offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
        }),
      ]);

      setOpenShift(currentShift || null);

      setVariances(
        Array.isArray(varianceResult?.rows) ? varianceResult.rows : [],
      );

      setTotal(Number(varianceResult?.total || 0));

      setPendingCount(Number(varianceResult?.pending_count || 0));

      setVariancePage(safePage);
    } catch (error) {
      console.error(error);

      showMessage(
        'error',
        error instanceof Error
          ? error.message
          : 'تعذر تحميل بيانات إدارة الشفتات',
      );
    } finally {
      setLoading(false);
    }
  }

  async function loadShiftUsers() {
    try {
      const users = await window.api.getCashShiftUsers();

      setShiftUsers(Array.isArray(users) ? users : []);
    } catch (error) {
      console.error('Failed to load shift users:', error);

      setShiftUsers([]);
    }
  }

  useEffect(() => {
    void loadShiftUsers();
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setVariancePage(1);
      void loadData(statusFilter, 1);
    }, 150);

    return () => {
      window.clearTimeout(handle);
    };
  }, [statusFilter, varianceUserId, varianceDateFrom, varianceDateTo]);

  useEffect(() => {
    function handleCashShiftChanged() {
      void loadData(statusFilter, variancePage);
    }

    window.addEventListener('cash-shift-changed', handleCashShiftChanged);

    return () => {
      window.removeEventListener('cash-shift-changed', handleCashShiftChanged);
    };
  }, [
    statusFilter,
    variancePage,
    varianceUserId,
    varianceDateFrom,
    varianceDateTo,
  ]);

  function openVarianceReview(variance: CashShiftVariance) {
    if (!isAdmin) {
      return;
    }

    if (!canResolveCashShiftVariance(variance)) {
      return;
    }

    setResolveTarget(variance);

    setResolutionType(variance.stage === 'opening' ? 'explained' : 'approved');

    setCorrectedOpeningAmount(
      variance.stage === 'opening' && openShift?.id === variance.shift_id
        ? String(openShift.opening_counted_amount ?? '')
        : '',
    );

    setReversalAccount('store_safe');

    setResolutionNotes('');

    setAdminPassword('');
  }

  function closeVarianceReview() {
    if (resolving) {
      return;
    }

    setResolveTarget(null);
    setCorrectedOpeningAmount('');
    setResolutionType('explained');
    setReversalAccount('store_safe');
    setResolutionNotes('');

    setAdminPassword('');
  }

  async function submitVarianceReview() {
    if (!resolveTarget || resolving) {
      return;
    }

    if (!resolutionNotes.trim()) {
      showMessage('error', 'اكتب نتيجة مراجعة فرق الشفت');

      return;
    }

    if (resolveTarget.stage === 'opening' && resolutionType === 'corrected') {
      const correctedAmount = Number(correctedOpeningAmount);

      if (
        correctedOpeningAmount.trim() === '' ||
        !Number.isFinite(correctedAmount) ||
        correctedAmount < 0
      ) {
        showMessage('error', 'اكتب الجرد الصحيح عند افتتاح الشفت');
        return;
      }
    }

    if (!adminPassword.trim()) {
      showMessage('error', 'اكتب كلمة مرور المدير');

      return;
    }

    setResolving(true);

    try {
      const result = await window.api.resolveCashShiftVariance({
        variance_id: resolveTarget.id,

        resolution_type: resolutionType,

        resolution_notes: resolutionNotes.trim(),
        corrected_opening_amount:
          resolutionType === 'corrected'
            ? Number(correctedOpeningAmount)
            : undefined,
        reversal_account:
          resolutionType === 'rejected' ? reversalAccount : undefined,

        admin_password: adminPassword,
      });

      if (!result?.success) {
        showMessage(
          'error',

          result?.message || 'تعذر مراجعة فرق الشفت. لم يتم تطبيق أي تغييرات.',

          4500,
        );

        return;
      }

      closeVarianceReview();

      if (resolutionType === 'corrected') {
        showMessage(
          'success',
          result.variance?.status === 'resolved'
            ? 'تم تصحيح جرد الافتتاح وإغلاق الفرق'
            : 'تم تصحيح الجرد وتحديث فرق الافتتاح المتبقي',
        );
      } else {
        showMessage(
          'success',
          resolutionType === 'explained'
            ? 'تم توثيق الفرق دون عكس التسوية أو التأثير على الربح'
            : resolutionType === 'rejected'
              ? 'تم عكس التسوية النقدية وإغلاق المراجعة دون تأثير على الربح'
              : 'تم اعتماد مراجعة فرق الشفت',
        );
      }

      await loadData(statusFilter, variancePage);
    } catch (error) {
      showMessage(
        'error',

        error instanceof Error && error.message
          ? error.message
          : 'تعذر مراجعة فرق الشفت. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setResolving(false);
    }
  }

  const hasVarianceFilters =
    statusFilter !== 'pending' ||
    Boolean(varianceUserId) ||
    Boolean(varianceDateFrom) ||
    Boolean(varianceDateTo);

  return (
    <div
      className="shifts-responsive-page"
      style={{
        display: 'grid',
        gap: '16px',
        minHeight: 0,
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

            background:
              message.type === 'error'
                ? 'rgba(239,68,68,0.95)'
                : 'rgba(16,185,129,0.95)',

            color: '#fff',

            fontWeight: 900,

            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
          }}
        >
          {message.text}
        </div>
      )}

      <section
        className="glass-card"
        style={{
          padding: '18px',
          borderRadius: '20px',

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
              margin: '0 0 7px',
            }}
          >
            إدارة الشفتات
          </h2>

          <p
            style={{
              margin: 0,

              color: '#94a3b8',

              fontWeight: 700,
            }}
          >
            متابعة الشفت الحالي ومراجعة فروق الجرد
          </p>
        </div>
      </section>

      <section
        className="shifts-summary-grid"
        style={{
          display: 'grid',

          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',

          gap: '12px',
        }}
      >
        <SummaryCard
          title="الشفت الحالي"
          value={openShift ? `#${openShift.id}` : 'لا يوجد'}
          subtitle={
            openShift
              ? openShift.opened_by_name || 'مستخدم غير معروف'
              : 'لا يوجد شفت مفتوح حاليًا'
          }
        />

        <SummaryCard
          title="رصيد افتتاح الشفت"
          value={openShift ? money(openShift.opening_counted_amount) : '—'}
          subtitle={openShift ? `فتح: ${formatDate(openShift.opened_at)}` : '—'}
        />

        <button
          type="button"
          title="اضغط لعرض فروق الشفتات التي تحتاج مراجعة"
          aria-label="عرض فروق الشفتات التي تحتاج مراجعة"
          onClick={() => {
            setStatusFilter('pending');
            setVarianceUserId('');
            setVarianceDateFrom('');
            setVarianceDateTo('');
            setVariancePage(1);

            document.getElementById('cash-shift-variances')?.scrollIntoView({
              behavior: 'smooth',
              block: 'start',
            });
          }}
          style={{
            width: '100%',
            height: '100%',
            padding: 0,
            margin: 0,
            border: 0,
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            textAlign: 'right',
            cursor: 'pointer',
            borderRadius: '18px',
          }}
        >
          <SummaryCard
            title="فروق تحتاج مراجعة"
            value={String(pendingCount)}
            subtitle="اضغط لعرض ومراجعة فروق الشيفتات"
            warning={pendingCount > 0}
          />
        </button>

        <SummaryCard
          title="نتائج الفلتر"
          value={String(total)}
          subtitle={getFilterLabel(statusFilter)}
        />
      </section>

      {openShift && (
        <section
          className="glass-card"
          style={{
            padding: '16px',

            borderRadius: '18px',

            direction: 'rtl',
          }}
        >
          <div
            className="shift-current-info-grid"
            style={{
              display: 'grid',

              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',

              gap: '12px',
            }}
          >
            <InfoItem label="رقم الشفت" value={`#${openShift.id}`} />

            <InfoItem
              label="صاحب الشفت"
              value={openShift.opened_by_name || '—'}
            />

            <InfoItem
              label="وقت الفتح"
              value={formatDate(openShift.opened_at)}
            />

            <InfoItem
              label="اليوم المالي"
              value={openShift.business_date || '—'}
            />

            <InfoItem
              label="رصيد الافتتاح"
              value={money(openShift.opening_counted_amount)}
            />

            <InfoItem
              label="فرق الافتتاح"
              value={money(openShift.opening_difference)}
            />

            <InfoItem label="الحالة" value="مفتوح" />
          </div>
        </section>
      )}

      <ShiftHistorySection users={shiftUsers} />

      <CashDrawerHistorySection users={shiftUsers} />

      <section
        id="cash-shift-variances"
        className="glass-card"
        style={{
          padding: '16px',

          borderRadius: '20px',

          minHeight: 0,

          display: 'grid',

          gap: '14px',
        }}
      >
        <PaginationBar
          page={variancePage}
          totalItems={total}
          loading={loading}
          onPageChange={(page) => {
            void loadData(statusFilter, page);
          }}
        />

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
            <h3
              style={{
                margin: '0 0 6px',
              }}
            >
              فروق الشفتات
            </h3>

            <div
              style={{
                color: '#94a3b8',

                fontSize: '13px',

                fontWeight: 700,
              }}
            >
              مراجعة فروق الافتتاح والإغلاق بدون إنشاء حركة مالية جديدة
            </div>
          </div>

          <div
            className="shift-variance-filters"
            style={{
              display: 'flex',
              gap: '8px',
              flexWrap: 'wrap',
              alignItems: 'end',
            }}
          >
            <Field label="الحالة">
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as VarianceStatusFilter);
                }}
                style={inputStyle}
              >
                <option value="pending">قيد المراجعة</option>

                <option value="resolved">تمت المراجعة</option>

                <option value="all">الكل</option>
              </select>
            </Field>

            <Field label="المستخدم">
              <select
                value={varianceUserId}
                onChange={(e) => setVarianceUserId(e.target.value)}
                style={inputStyle}
              >
                <option value="">كل المستخدمين</option>

                {shiftUsers.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                    {user.role === 'admin' ? ' — مدير' : ' — كاشير'}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="من">
              <input
                type="date"
                value={varianceDateFrom}
                onChange={(e) => setVarianceDateFrom(e.target.value)}
                style={inputStyle}
              />
            </Field>

            <Field label="إلى">
              <input
                type="date"
                value={varianceDateTo}
                onChange={(e) => setVarianceDateTo(e.target.value)}
                style={inputStyle}
              />
            </Field>

            {hasVarianceFilters && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('pending');
                  setVarianceUserId('');
                  setVarianceDateFrom('');
                  setVarianceDateTo('');
                  setVariancePage(1);
                }}
                style={secondaryButtonStyle}
              >
                مسح الفلتر
              </button>
            )}
          </div>
        </div>

        <div
          className="shift-variance-table-wrap"
          style={{
            overflow: 'auto',

            border: '1px solid rgba(255,255,255,0.08)',

            borderRadius: '14px',
          }}
        >
          <table
            className="shift-variance-responsive-table"
            style={{
              width: '100%',

              minWidth: 0,

              borderCollapse: 'collapse',

              direction: 'rtl',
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

                <th data-column="stage" style={thStyle}>
                  المرحلة
                </th>

                <th data-column="kind" style={thStyle}>
                  الفرق
                </th>

                <th data-column="amount" style={thStyle}>
                  المبلغ
                </th>

                <th data-column="date" style={thStyle}>
                  التاريخ
                </th>

                <th data-column="status" style={thStyle}>
                  الحالة
                </th>

                <th data-column="resolution" style={thStyle}>
                  نتيجة المراجعة
                </th>

                <th data-column="actions" style={thStyle}>
                  إجراء
                </th>
              </tr>
            </thead>

            <tbody>
              {loading && (
                <tr>
                  <td
                    colSpan={9}
                    style={{
                      ...tdStyle,

                      textAlign: 'center',

                      padding: '28px',
                    }}
                  >
                    جاري التحميل...
                  </td>
                </tr>
              )}

              {!loading &&
                variances.map((variance) => (
                  <tr
                    key={variance.id}
                    style={{
                      borderTop: '1px solid rgba(255,255,255,0.06)',
                    }}
                  >
                    <td data-column="shift" data-label="الشفت" style={tdStyle}>
                      #{variance.shift_id}
                    </td>

                    <td
                      data-column="cashier"
                      data-label="الكاشير"
                      style={tdStyle}
                    >
                      {variance.opened_by_name || '—'}
                    </td>

                    <td
                      data-column="stage"
                      data-label="المرحلة"
                      style={tdStyle}
                    >
                      {getCashShiftVarianceStageLabel(variance.stage)}
                    </td>

                    <td data-column="kind" data-label="الفرق" style={tdStyle}>
                      <strong
                        style={{
                          color:
                            variance.kind === 'shortage'
                              ? '#f87171'
                              : '#34d399',
                        }}
                      >
                        {getCashShiftVarianceKindLabel(variance.kind)}
                      </strong>
                    </td>

                    <td
                      data-column="amount"
                      data-label="المبلغ"
                      style={{
                        ...tdStyle,

                        fontWeight: 900,
                      }}
                    >
                      {money(variance.amount)}
                    </td>

                    <td data-column="date" data-label="التاريخ" style={tdStyle}>
                      {formatDate(variance.created_at)}
                    </td>

                    <td
                      data-column="status"
                      data-label="الحالة"
                      style={tdStyle}
                    >
                      <span
                        style={{
                          color:
                            variance.status === 'pending'
                              ? '#fbbf24'
                              : '#34d399',

                          fontWeight: 900,
                        }}
                      >
                        {getCashShiftVarianceStatusLabel(variance.status)}
                      </span>
                    </td>

                    <td
                      data-column="resolution"
                      data-label="نتيجة المراجعة"
                      style={tdStyle}
                    >
                      {variance.status === 'resolved' ? (
                        <div
                          style={{
                            display: 'grid',

                            gap: '4px',
                          }}
                        >
                          <strong>
                            {getCashShiftVarianceResolutionLabel(
                              variance.resolution_type,
                            )}
                          </strong>

                          <span
                            style={{
                              color: '#94a3b8',

                              fontSize: '11px',

                              whiteSpace: 'normal',
                            }}
                          >
                            {variance.resolution_notes || '—'}
                          </span>

                          <span
                            style={{
                              color: '#64748b',

                              fontSize: '10px',
                            }}
                          >
                            {variance.resolved_by_name || '—'}

                            {' • '}

                            {formatDate(variance.resolved_at)}
                          </span>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td
                      data-column="actions"
                      data-label="إجراء"
                      style={tdStyle}
                    >
                      {isAdmin && canResolveCashShiftVariance(variance) ? (
                        <button
                          type="button"
                          onClick={() => openVarianceReview(variance)}
                          style={{
                            ...primaryButtonStyle,

                            height: '32px',

                            padding: '0 12px',

                            fontSize: '11px',
                          }}
                        >
                          مراجعة
                        </button>
                      ) : (
                        <span
                          style={{
                            color: '#64748b',

                            fontSize: '11px',
                          }}
                        >
                          مكتملة
                        </span>
                      )}
                    </td>
                  </tr>
                ))}

              {!loading && variances.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    style={{
                      ...tdStyle,

                      textAlign: 'center',

                      padding: '34px',

                      color: '#94a3b8',
                    }}
                  >
                    لا توجد فروق شفتات بهذه الحالة
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {isAdmin && resolveTarget && (
        <div
          className="theme-modal-overlay shift-variance-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card shift-variance-dialog"
            style={modalCardStyle}
          >
            <div
              style={{
                display: 'flex',

                justifyContent: 'space-between',

                gap: '12px',

                alignItems: 'center',

                marginBottom: '16px',
              }}
            >
              <div>
                <h3
                  style={{
                    margin: '0 0 5px',
                  }}
                >
                  مراجعة فرق الشفت #{resolveTarget.shift_id}
                </h3>

                <div
                  style={{
                    color: '#94a3b8',

                    fontSize: '12px',
                  }}
                >
                  {getCashShiftVarianceKindLabel(resolveTarget.kind)}

                  {' — '}

                  {money(resolveTarget.amount)}
                </div>
              </div>

              <button
                type="button"
                onClick={closeVarianceReview}
                style={closeButtonStyle}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'grid',

                gap: '12px',
              }}
            >
              <Field label="نتيجة المراجعة">
                <select
                  value={resolutionType}
                  onChange={(e) =>
                    setResolutionType(e.target.value as ResolutionType)
                  }
                  style={inputStyle}
                >
                  {resolveTarget.stage === 'closing' ? (
                    <>
                      <option value="approved">
                        نعم - اعتماد الفرق كفرق حقيقي
                      </option>

                      <option value="rejected">
                        لا - سأقوم بتسجيل العملية الصحيحة يدويًا
                      </option>
                    </>
                  ) : (
                    <>
                      <option value="explained">
                        توثيق سبب الفرق فقط - بدون عكس التسوية أو تأثير على
                        الربح
                      </option>

                      {resolveTarget.shift_status === 'closed' && (
                        <option value="rejected">
                          عدم اعتماد الفرق وعكس التسوية النقدية - بدون تأثير على
                          الربح
                        </option>
                      )}

                      <option value="approved">
                        اعتماد الفرق كعجز / زيادة حقيقية
                      </option>

                      {resolveTarget.shift_status === 'open' && (
                        <option value="corrected">تصحيح جرد الافتتاح</option>
                      )}
                    </>
                  )}
                </select>
              </Field>

              {resolutionType === 'rejected' && (
                <Field
                  label={
                    resolveTarget.stage === 'opening'
                      ? 'الحساب الذي سيتم عكس تسوية الافتتاح عليه'
                      : 'الحساب الذي ستسجل عليه العملية الصحيحة'
                  }
                >
                  <select
                    value={reversalAccount}
                    onChange={(e) => setReversalAccount(e.target.value)}
                    style={inputStyle}
                  >
                    {VARIANCE_REVERSAL_ACCOUNT_OPTIONS.filter((option) =>
                      isFinancialAccountOpen(paymentCatalog, option.value),
                    )
                      .map((option) => ({
                        ...option,
                        label:
                          configuredAccountLabel(
                            paymentCatalog,
                            option.value,
                          ) ?? option.label,
                      }))
                      .map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                  </select>

                  <div
                    style={{
                      marginTop: '6px',
                      color: '#94a3b8',
                      fontSize: '12px',
                      lineHeight: 1.7,
                    }}
                  >
                    استخدم نفس الحساب عند تسجيل البيع أو المصروف أو التحصيل
                    الصحيح.
                  </div>
                </Field>
              )}

              <Field label="ملاحظات المراجعة">
                <textarea
                  value={resolutionNotes}
                  onChange={(e) => setResolutionNotes(e.target.value)}
                  placeholder="اكتب سبب الفرق ونتيجة المراجعة"
                  style={{
                    ...inputStyle,

                    height: '100px',

                    padding: '10px 12px',

                    resize: 'vertical',
                  }}
                />
              </Field>

              {resolveTarget.stage === 'opening' &&
                resolutionType === 'corrected' && (
                  <Field label="الجرد الصحيح عند افتتاح الشفت">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={correctedOpeningAmount}
                      onChange={(e) =>
                        setCorrectedOpeningAmount(e.target.value)
                      }
                      placeholder="اكتب المبلغ الصحيح"
                      style={inputStyle}
                    />

                    <div
                      style={{
                        marginTop: '6px',
                        color: '#94a3b8',
                        fontSize: '12px',
                        lineHeight: 1.7,
                      }}
                    >
                      سيتم تعديل رصيد درج المحل وإعادة حساب فرق الافتتاح. إذا
                      أصبح الفرق صفر سيتم إغلاق المراجعة تلقائيًا.
                    </div>
                  </Field>
                )}

              <Field label="كلمة مرور المدير">
                <input
                  type="password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="كلمة مرور المدير"
                  style={inputStyle}
                />
              </Field>

              <div
                style={{
                  display: 'flex',

                  gap: '10px',
                }}
              >
                <button
                  type="button"
                  disabled={resolving}
                  onClick={() => void submitVarianceReview()}
                  style={{
                    ...primaryButtonStyle,

                    flex: 1,

                    opacity: resolving ? 0.6 : 1,
                  }}
                >
                  {resolving ? 'جاري الحفظ...' : 'اعتماد المراجعة'}
                </button>

                <button
                  type="button"
                  disabled={resolving}
                  onClick={closeVarianceReview}
                  style={{
                    ...secondaryButtonStyle,

                    flex: 1,
                  }}
                >
                  رجوع
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function getFilterLabel(filter: VarianceStatusFilter) {
  switch (filter) {
    case 'pending':
      return 'الفروق قيد المراجعة';

    case 'resolved':
      return 'الفروق التي تمت مراجعتها';

    default:
      return 'كل فروق الشفتات';
  }
}

function money(value: unknown) {
  return formatMoney(value);
}

function formatDate(value?: string | null) {
  return formatStoreExecutionTime(value);
}

function SummaryCard({
  title,
  value,
  subtitle,
  warning = false,
}: {
  title: string;
  value: string;
  subtitle: string;
  warning?: boolean;
}) {
  return (
    <div
      className="glass-card shift-summary-card"
      style={{
        padding: '16px',

        borderRadius: '18px',

        display: 'grid',

        gap: '7px',

        direction: 'rtl',

        border: warning
          ? '1px solid rgba(245,158,11,0.35)'
          : '1px solid rgba(255,255,255,0.08)',
      }}
    >
      <div
        style={{
          color: '#94a3b8',

          fontWeight: 800,

          fontSize: '13px',
        }}
      >
        {title}
      </div>

      <strong
        style={{
          fontSize: '24px',

          color: warning ? '#fbbf24' : '#f8fafc',
        }}
      >
        {value}
      </strong>

      <div
        style={{
          color: '#64748b',

          fontWeight: 700,

          fontSize: '12px',
        }}
      >
        {subtitle}
      </div>
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        display: 'grid',

        gap: '5px',

        padding: '12px',

        borderRadius: '12px',

        background: 'rgba(255,255,255,0.04)',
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

      <strong>{value}</strong>
    </div>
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
    <label
      style={{
        display: 'grid',

        gap: '5px',
      }}
    >
      <span
        style={{
          color: '#94a3b8',

          fontWeight: 800,

          fontSize: '12px',
        }}
      >
        {label}
      </span>

      {children}
    </label>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%',

  minHeight: '42px',

  borderRadius: '11px',

  border: '1px solid rgba(255,255,255,0.10)',

  background: 'rgba(255,255,255,0.05)',

  color: '#fff',

  outline: 'none',

  padding: '0 12px',

  direction: 'rtl',

  boxSizing: 'border-box',
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',

  minHeight: '42px',

  borderRadius: '11px',

  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',

  color: '#fff',

  fontWeight: 900,

  padding: '0 16px',

  cursor: 'pointer',
};

const secondaryButtonStyle: React.CSSProperties = {
  minHeight: '42px',

  borderRadius: '11px',

  border: '1px solid rgba(255,255,255,0.12)',

  background: 'rgba(255,255,255,0.06)',

  color: '#fff',

  fontWeight: 900,

  padding: '0 16px',

  cursor: 'pointer',
};

const thStyle: React.CSSProperties = {
  padding: '12px',

  color: '#cbd5e1',

  fontWeight: 900,

  textAlign: 'right',

  whiteSpace: 'nowrap',

  background: 'rgba(255,255,255,0.03)',
};

const tdStyle: React.CSSProperties = {
  padding: '12px',

  color: '#e5e7eb',

  textAlign: 'right',

  whiteSpace: 'nowrap',
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',

  inset: 0,

  zIndex: 1000000,

  display: 'flex',

  alignItems: 'center',

  justifyContent: 'center',

  padding: '20px',

  background: 'rgba(2,6,23,0.82)',

  backdropFilter: 'blur(7px)',
};

const modalCardStyle: React.CSSProperties = {
  width: '520px',

  maxWidth: '100%',

  padding: '18px',

  borderRadius: '20px',

  background: 'var(--bg-soft)',

  border: '1px solid var(--border)',

  color: 'var(--text)',

  direction: 'rtl',

  boxShadow: '0 30px 100px rgba(0,0,0,0.75)',
};

const closeButtonStyle: React.CSSProperties = {
  width: '34px',

  height: '34px',

  borderRadius: '10px',

  border: '1px solid rgba(255,255,255,0.12)',

  background: 'rgba(255,255,255,0.05)',

  color: 'var(--text)',

  fontSize: '18px',

  cursor: 'pointer',
};
