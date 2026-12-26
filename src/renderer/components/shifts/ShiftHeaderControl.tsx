import {
  getExecutionTimeParts,
  formatCalendarDate,
} from '../../utils/store-time-display';

import {
  formatStoreDateTime,
  getStoreDateKey,
  getStoredTimestampBusinessDate,
  isPreviousBusinessDate,
  keepLeftToRight,
} from '../../../shared/business-time';
import { useEffect, useMemo, useState } from 'react';
import {
  getStoredShiftCloseReceiptData,
  printShiftCloseReceipt,
} from '../../utils/shiftReceiptPrint';
import { formatMoney } from '../../../shared/money';

type ShiftUser = {
  id: number;
  name: string;
  role: string;
};

type CashShift = {
  id: number;
  status: 'open' | 'closed';

  opened_by: number;
  opened_by_name?: string | null;
  opened_at: string;
  business_date?: string | null;
  closed_at?: string | null;
  opening_counted_amount: number;
  opening_difference: number;

  expected_closing_amount?: number | null;
  closing_counted_amount?: number | null;
  closing_difference?: number | null;

  left_for_next_shift?: number | null;
  safe_transfer_amount?: number | null;
};

type ClosingPreview = {
  shift_id: number;
  opening_counted_amount: number;
  cash_in: number;
  cash_out: number;
  expected_closing_amount: number;

  breakdown: Array<{
    type: string;
    direction: 'in' | 'out';
    total: number;
  }>;
};

type OpeningPreview = {
  can_open: boolean;

  open_shift: CashShift | null;
  has_previous_shift: boolean;
  previous_shift_id: number | null;

  expected_opening_amount: number | null;

  previous_closed_at?: string | null;

  previous_business_date?: string | null;
  previous_continuity_date?: string | null;
  suggested_business_date: string;

  business_date_gap_days: number;

  clock_moved_backward: boolean;

  requires_date_confirmation: boolean;
};

type Props = {
  user: ShiftUser | null;
  isLight: boolean;
  isMobile: boolean;
};

function money(value: unknown) {
  return formatMoney(value);
}

function formatShiftTime(value?: string | null) {
  if (!value) {
    return '';
  }

  const parts = getExecutionTimeParts(value);

  return keepLeftToRight(parts.time);
}

export default function ShiftHeaderControl({ user, isLight, isMobile }: Props) {
  const [openShift, setOpenShift] = useState<CashShift | null>(null);

  const [currentStoreDate, setCurrentStoreDate] = useState(() =>
    getStoreDateKey(),
  );

  const shiftBusinessDate =
    openShift?.business_date ||
    getStoredTimestampBusinessDate(openShift?.opened_at);

  const hasPreviousBusinessDate =
    Boolean(openShift) &&
    isPreviousBusinessDate(shiftBusinessDate, currentStoreDate);

  useEffect(() => {
    if (!openShift?.id) {
      return;
    }

    function refreshStoreDate() {
      setCurrentStoreDate(getStoreDateKey());
    }

    refreshStoreDate();

    const timer = window.setInterval(refreshStoreDate, 15000);

    window.addEventListener('focus', refreshStoreDate);

    return () => {
      window.clearInterval(timer);

      window.removeEventListener('focus', refreshStoreDate);
    };
  }, [openShift?.id]);

  const [modal, setModal] = useState<'open' | 'close' | null>(null);

  const [openingPreview, setOpeningPreview] = useState<OpeningPreview | null>(
    null,
  );

  const [closingPreview, setClosingPreview] = useState<ClosingPreview | null>(
    null,
  );

  const [openingAmount, setOpeningAmount] = useState('');

  const [closingAmount, setClosingAmount] = useState('');

  const [leftForNextShift, setLeftForNextShift] = useState('');

  const [closeReason, setCloseReason] = useState('');

  const [adminPassword, setAdminPassword] = useState('');
  const [openingAdminUsername, setOpeningAdminUsername] = useState('');

  const [openingAdminPassword, setOpeningAdminPassword] = useState('');
  const [clockApproval, setClockApproval] =
    useState<Awaited<ReturnType<typeof window.api.getOpenShiftClockApproval>>>(
      null,
    );

  const [clockApprovalOpen, setClockApprovalOpen] = useState(false);

  const [clockAdminUsername, setClockAdminUsername] = useState('');

  const [clockAdminPassword, setClockAdminPassword] = useState('');

  const [clockApprovalError, setClockApprovalError] = useState('');

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{
    id: number;
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  function showToast(
    type: 'success' | 'error',

    message: string,

    duration = 2600,
  ) {
    const nextToast = {
      id: Date.now() + Math.random(),

      type,
      message,
    };

    setToast(nextToast);

    window.setTimeout(() => {
      setToast((current) => (current?.id === nextToast.id ? null : current));
    }, duration);
  }

  async function refreshShift() {
    try {
      const shift = await window.api.getOpenCashShift();

      setOpenShift(shift || null);
    } catch (err) {
      console.error('Failed to load open cash shift:', err);
    }
  }

  useEffect(() => {
    if (!user?.id) {
      setOpenShift(null);
      return;
    }

    void refreshShift();
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setClockApproval(null);
      return;
    }

    let active = true;

    async function checkApproval() {
      try {
        const result = await window.api.getOpenShiftClockApproval();

        if (active) {
          setClockApproval(result);
        }
      } catch {
        // Runtime clock failures remain hard locks.
        // They must not become administrator overrides.
      }
    }

    void checkApproval();

    const timer = window.setInterval(checkApproval, 15000);

    window.addEventListener('focus', checkApproval);

    return () => {
      active = false;
      window.clearInterval(timer);

      window.removeEventListener('focus', checkApproval);
    };
  }, [user?.id, openShift?.id]);

  async function openClockApprovalDialog() {
    setBusy(true);

    try {
      const result = await window.api.getOpenShiftClockApproval();

      setClockApproval(result);

      if (!result) {
        showToast('success', 'لا يوجد اعتماد توقيت مطلوب');

        return;
      }

      setClockAdminUsername('');
      setClockAdminPassword('');
      setClockApprovalError('');
      setClockApprovalOpen(true);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'تعذر التحقق من توقيت الجهاز',
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitClockApproval() {
    if (!clockApproval) {
      return;
    }

    if (
      !clockAdminPassword.trim() ||
      (user?.role !== 'admin' && !clockAdminUsername.trim())
    ) {
      setClockApprovalError('أدخل بيانات اعتماد المدير');

      return;
    }

    setBusy(true);
    setClockApprovalError('');

    try {
      await window.api.approveOpenShiftClock({
        shift_id: clockApproval.shift_id,
        previous_reference_ms: clockApproval.previous_reference_ms,
        current_epoch_ms: clockApproval.current_epoch_ms,
        admin_username: clockAdminUsername || undefined,
        admin_password: clockAdminPassword,
      });

      setClockAdminPassword('');
      setClockAdminUsername('');
      setClockApproval(null);
      setClockApprovalOpen(false);

      showToast('success', 'تم اعتماد التوقيت');

      await refreshShift();
    } catch (err) {
      setClockApprovalError(
        err instanceof Error ? err.message : 'تعذر اعتماد التوقيت',
      );
    } finally {
      setBusy(false);
    }
  }

  const canCloseShift = useMemo(() => {
    if (!openShift || !user) {
      return false;
    }

    return (
      user.role === 'admin' || Number(openShift.opened_by) === Number(user.id)
    );
  }, [openShift, user]);

  const adminClosingOtherShift = Boolean(
    openShift &&
    user?.role === 'admin' &&
    Number(openShift.opened_by) !== Number(user.id),
  );

  const closingDifference =
    user?.role === 'admin' &&
    closingPreview &&
    closingAmount.trim() !== '' &&
    Number.isFinite(Number(closingAmount))
      ? Number(closingAmount) - Number(closingPreview.expected_closing_amount)
      : null;

  const safeTransferAmount =
    closingAmount.trim() !== '' &&
    leftForNextShift.trim() !== '' &&
    Number.isFinite(Number(closingAmount)) &&
    Number.isFinite(Number(leftForNextShift))
      ? Number(closingAmount) - Number(leftForNextShift)
      : null;

  async function openOpeningModal() {
    setBusy(true);

    try {
      const preview = await window.api.getCashShiftOpeningPreview();

      if (!preview.can_open) {
        setOpenShift(preview.open_shift || null);

        return;
      }

      if (preview.clock_moved_backward) {
        showToast(
          'error',

          `تاريخ الجهاز أقدم من آخر شفت${
            preview.previous_continuity_date || preview.previous_business_date
              ? ` بتاريخ ${
                  preview.previous_continuity_date ||
                  preview.previous_business_date
                }`
              : ''
          }. اضبط تاريخ الجهاز الصحيح أولًا.`,

          6500,
        );

        return;
      }

      setOpeningPreview(preview);

      setOpeningAmount('');

      setOpeningAdminUsername('');

      setOpeningAdminPassword('');

      setModal('open');
    } catch (err) {
      showToast(
        'error',

        err instanceof Error && err.message
          ? err.message
          : 'تعذر تحميل بيانات فتح الشفت',

        6500,
      );
    } finally {
      setBusy(false);
    }
  }

  async function openClosingModal() {
    if (!openShift) {
      return;
    }

    setBusy(true);

    try {
      await window.api.checkCashShiftClock();
      /*
       * الأدمن فقط يرى preview المالي.
       *
       * الكاشير يدخل عدّه Blind
       * بدون معرفة هدف النظام.
       */
      if (user?.role === 'admin') {
        const preview = await window.api.getCashShiftExpectedBalance(
          openShift.id,
        );

        setClosingPreview(preview);
      } else {
        setClosingPreview(null);
      }

      setClosingAmount('');
      setLeftForNextShift('');
      setCloseReason('');
      setAdminPassword('');

      setModal('close');
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'تعذر تحميل بيانات إغلاق الشفت',
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitOpenShift() {
    const amount = Number(openingAmount);

    if (openingAmount.trim() === '' || !Number.isFinite(amount) || amount < 0) {
      showToast('error', 'اكتب المبلغ الموجود فعليًا في الدرج');

      return;
    }

    if (openingPreview?.requires_date_confirmation) {
      if (user?.role !== 'admin' && !openingAdminUsername.trim()) {
        showToast('error', 'اكتب اسم مستخدم المدير لتأكيد تاريخ الشفت');

        return;
      }

      if (!openingAdminPassword.trim()) {
        showToast('error', 'اكتب كلمة مرور المدير لتأكيد تاريخ الشفت');

        return;
      }
    }

    setBusy(true);

    try {
      const shift = await window.api.openCashShift({
        opening_counted_amount: amount,

        admin_username:
          openingPreview?.requires_date_confirmation && user?.role !== 'admin'
            ? openingAdminUsername.trim()
            : undefined,

        admin_password: openingPreview?.requires_date_confirmation
          ? openingAdminPassword
          : undefined,
      });

      setOpenShift(shift);
      setModal(null);

      window.dispatchEvent(
        new CustomEvent('cash-shift-changed', {
          detail: shift,
        }),
      );

      showToast('success', 'تم فتح الشفت وتسجيل جرد الافتتاح');
    } catch (err) {
      showToast(
        'error',

        err instanceof Error && err.message
          ? err.message
          : 'تعذر فتح الشفت. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitCloseShift() {
    if (!openShift) {
      return;
    }

    const counted = Number(closingAmount);

    const leftAmount = Number(leftForNextShift);

    if (
      closingAmount.trim() === '' ||
      !Number.isFinite(counted) ||
      counted < 0
    ) {
      showToast('error', 'اكتب المبلغ الفعلي بعد عد الدرج');

      return;
    }

    if (
      leftForNextShift.trim() === '' ||
      !Number.isFinite(leftAmount) ||
      leftAmount < 0
    ) {
      showToast('error', 'اكتب المبلغ المتروك للشفت التالي');

      return;
    }

    if (leftAmount > counted) {
      showToast('error', 'المبلغ المتروك أكبر من الموجود في الدرج');

      return;
    }

    if (adminClosingOtherShift && !closeReason.trim()) {
      showToast('error', 'اكتب سبب إغلاق المدير للشفت');

      return;
    }

    if (adminClosingOtherShift && !adminPassword.trim()) {
      showToast('error', 'اكتب كلمة مرور المدير');

      return;
    }

    setBusy(true);

    try {
      const closedShift = await window.api.closeCashShift({
        shift_id: openShift.id,

        closing_counted_amount: counted,

        left_for_next_shift: leftAmount,

        close_reason: closeReason.trim() || null,
        admin_password: adminClosingOtherShift ? adminPassword : undefined,
      });

      setOpenShift(null);
      setModal(null);

      window.dispatchEvent(
        new CustomEvent('cash-shift-changed', {
          detail: null,
        }),
      );

      if (user?.role === 'cashier') {
        const receiptData = getStoredShiftCloseReceiptData(
          closedShift,
          openShift.opened_by_name || user.name || 'الكاشير',
        );

        if (!receiptData) {
          showToast(
            'error',
            'تم إغلاق الشفت لكن بيانات إيصال الإغلاق غير مكتملة',
          );
          return;
        }

        try {
          const printResult = await printShiftCloseReceipt(
            receiptData,
            'shift_close',
          );

          if (printResult.canceled) {
            showToast('success', 'تم إغلاق الشفت بدون طباعة إيصال الإغلاق');
          } else if (printResult.ok) {
            showToast('success', 'تم إغلاق الشفت وطباعة إيصال الإغلاق');
          } else {
            showToast(
              'error',
              `تم إغلاق الشفت لكن ${printResult.message || 'تعذر طباعة الإيصال'}`,
            );
          }
        } catch {
          showToast('error', 'تم إغلاق الشفت لكن تعذر طباعة إيصال الإغلاق');
        }
      } else {
        showToast('success', 'تم إغلاق الشفت وتسجيل نتيجة الجرد');
      }
    } catch (err) {
      showToast(
        'error',

        err instanceof Error && err.message
          ? err.message
          : 'تعذر إغلاق الشفت. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitEmergencyForceClose() {
    if (!openShift || !adminClosingOtherShift) {
      return;
    }

    if (!closeReason.trim()) {
      showToast('error', 'اكتب سبب الإغلاق الطارئ');

      return;
    }

    if (!adminPassword.trim()) {
      showToast('error', 'اكتب كلمة مرور المدير');

      return;
    }

    setBusy(true);

    try {
      await window.api.forceCloseCashShift({
        shift_id: openShift.id,

        reason: closeReason.trim(),

        admin_password: adminPassword,
      });

      setOpenShift(null);

      setModal(null);

      window.dispatchEvent(
        new CustomEvent('cash-shift-changed', {
          detail: null,
        }),
      );

      showToast(
        'success',
        'تم الإغلاق الطارئ بدون تسجيل جرد وهمي. أي فرق فعلي سيظهر عند افتتاح الشفت التالي.',
        4500,
      );
    } catch (err) {
      showToast(
        'error',

        err instanceof Error && err.message
          ? err.message
          : 'تعذر تنفيذ الإغلاق الطارئ. لم يتم تطبيق أي تغييرات.',

        4500,
      );
    } finally {
      setBusy(false);
    }
  }

  const panelBackground = isLight ? '#ffffff' : '#111827';

  const textColor = isLight ? '#0f172a' : '#f8fafc';

  const mutedColor = isLight ? '#64748b' : '#94a3b8';

  const inputStyle: React.CSSProperties = {
    width: '100%',
    height: '46px',
    boxSizing: 'border-box',
    borderRadius: '12px',
    border: isLight ? '1px solid #cbd5e1' : '1px solid #334155',
    background: isLight ? '#f8fafc' : '#0f172a',
    color: textColor,
    padding: '0 12px',
    fontSize: '16px',
    outline: 'none',
  };

  const secondaryButtonStyle: React.CSSProperties = {
    minHeight: '42px',
    padding: '0 16px',
    borderRadius: '12px',
    border: isLight ? '1px solid #cbd5e1' : '1px solid #475569',
    background: 'transparent',
    color: textColor,
    fontWeight: 800,
    cursor: 'pointer',
  };

  const primaryButtonStyle: React.CSSProperties = {
    minHeight: '42px',
    padding: '0 18px',
    borderRadius: '12px',
    border: 'none',
    background: '#2563eb',
    color: '#ffffff',
    fontWeight: 900,
    cursor: 'pointer',
  };

  return (
    <>
      {toast && (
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
              toast.type === 'success'
                ? 'rgba(16,185,129,0.96)'
                : 'rgba(239,68,68,0.96)',

            color: '#fff',

            fontWeight: 900,

            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',

            pointerEvents: 'none',

            direction: 'rtl',
          }}
        >
          {toast.message}
        </div>
      )}
      <div
        className="shift-header-responsive-control"
        style={{
          minHeight: '42px',
          display: 'flex',
          alignItems: 'center',
          gap: '9px',
          padding: isMobile ? '6px 8px' : '6px 10px',
          borderRadius: '12px',
          background: openShift
            ? 'rgba(34,197,94,0.10)'
            : 'rgba(239,68,68,0.10)',
          border: openShift
            ? '1px solid rgba(34,197,94,0.30)'
            : '1px solid rgba(239,68,68,0.30)',
          whiteSpace: 'nowrap',
        }}
      >
        <div>
          <div
            style={{
              fontSize: '13px',
              fontWeight: 900,
              color: openShift
                ? isLight
                  ? '#15803d'
                  : '#86efac'
                : isLight
                  ? '#b91c1c'
                  : '#fca5a5',
            }}
          >
            {openShift
              ? `🟢 شفت #${openShift.id} مفتوح`
              : '🔴 لا يوجد شفت مفتوح'}
          </div>

          {hasPreviousBusinessDate && (
            <div
              role="status"
              title="العمليات الحالية ما زالت محسوبة على يوم العمل الأصلي للشفت"
              style={{
                marginTop: '4px',
                fontSize: '11px',
                fontWeight: 800,
                lineHeight: 1.6,
                color: isLight ? '#92400e' : '#fbbf24',
                whiteSpace: 'normal',
              }}
            >
              ⚠ يوم عمل سابق:{' '}
              <bdi dir="ltr">{formatCalendarDate(shiftBusinessDate)}</bdi>
            </div>
          )}

          {openShift && !isMobile && (
            <div
              style={{
                marginTop: '2px',
                fontSize: '11px',
                color: mutedColor,
              }}
            >
              {openShift.opened_by_name || 'مستخدم'} •{' '}
              {formatShiftTime(openShift.opened_at)}
            </div>
          )}
        </div>

        {clockApproval ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void openClockApprovalDialog()}
            style={{
              ...primaryButtonStyle,
              minHeight: '34px',
              padding: '0 12px',
              background: '#b45309',
            }}
          >
            اعتماد التوقيت
          </button>
        ) : !openShift ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void openOpeningModal()}
            style={{
              ...primaryButtonStyle,
              minHeight: '34px',
              padding: '0 12px',
            }}
          >
            فتح شفت
          </button>
        ) : canCloseShift ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void openClosingModal()}
            style={{
              ...primaryButtonStyle,
              minHeight: '34px',
              padding: '0 12px',
              background: '#dc2626',
            }}
          >
            إغلاق الشفت
          </button>
        ) : (
          <span
            style={{
              fontSize: '11px',
              color: mutedColor,
            }}
          >
            الشفت تابع لـ {openShift.opened_by_name || 'مستخدم آخر'}
          </span>
        )}
      </div>

      {clockApprovalOpen && clockApproval && (
        <div
          className="theme-modal-overlay shift-header-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0,0,0,0.65)',
            padding: '16px',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="اعتماد توقيت الجهاز"
            dir="rtl"
            style={{
              width: '460px',
              maxWidth: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              background: panelBackground,
              color: textColor,
              padding: '22px',
              borderRadius: '18px',
              display: 'grid',
              gap: '14px',
              boxSizing: 'border-box',
            }}
          >
            <h3 style={{ margin: 0 }}>اعتماد توقيت الجهاز</h3>

            <div
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'rgba(245,158,11,0.12)',
                border: '1px solid rgba(245,158,11,0.4)',
                lineHeight: 1.8,
              }}
            >
              {clockApproval.reason === 'clock_changed'
                ? 'ساعة الجهاز اتغيرت بعد آخر استخدام للبرنامج. لو الوقت الحالي غلط رجّعه للصحيح من غير اعتماد.'
                : 'تم اكتشاف انقطاع زمني كبير. تأكد من صحة تاريخ ووقت الجهاز قبل الاعتماد.'}
              {clockApproval.shift_id !== null && (
                <>
                  <br />
                  الشفت: #{clockApproval.shift_id}
                  <br />
                  يوم العمل: {clockApproval.business_date}
                  <br />
                  لن يتم تغيير يوم العمل المحفوظ.
                </>
              )}
            </div>

            <div style={{ color: mutedColor }}>
              آخر وقت معتمد:{' '}
              <bdi dir="ltr">
                {formatStoreDateTime(clockApproval.previous_reference_ms)}
              </bdi>
              <br />
              {clockApproval.expected_epoch_ms !== null && (
                <>
                  الوقت المفروض دلوقتي:{' '}
                  <bdi dir="ltr">
                    {formatStoreDateTime(clockApproval.expected_epoch_ms)}
                  </bdi>
                  <br />
                </>
              )}
              الوقت المطلوب اعتماده:{' '}
              <bdi dir="ltr">
                {formatStoreDateTime(clockApproval.current_epoch_ms)}
              </bdi>
            </div>

            {user?.role !== 'admin' && (
              <input
                aria-label="اسم مستخدم المدير"
                placeholder="اسم مستخدم المدير"
                autoComplete="off"
                value={clockAdminUsername}
                onChange={(event) => setClockAdminUsername(event.target.value)}
                disabled={busy}
                style={inputStyle}
              />
            )}

            <input
              type="password"
              aria-label="كلمة مرور المدير"
              placeholder="كلمة مرور المدير"
              autoComplete="off"
              value={clockAdminPassword}
              onChange={(event) => setClockAdminPassword(event.target.value)}
              disabled={busy}
              style={inputStyle}
            />

            {clockApprovalError && (
              <div role="alert" style={{ color: '#ef4444' }}>
                {clockApprovalError}
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void submitClockApproval()}
              style={primaryButtonStyle}
            >
              اعتماد التوقيت
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setClockApprovalOpen(false);
                setClockAdminPassword('');
                setClockAdminUsername('');
                setClockApprovalError('');
              }}
              style={secondaryButtonStyle}
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {modal === 'open' && (
        <div
          className="theme-modal-overlay shift-header-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '18px',
          }}
        >
          <div
            className="theme-modal-card shift-header-dialog shift-header-open-dialog"
            dir="rtl"
            style={{
              width: 'min(520px, 100%)',
              borderRadius: '20px',
              padding: '22px',
              background: panelBackground,
              color: textColor,
              boxShadow: '0 24px 80px rgba(0,0,0,0.35)',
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
              <div>
                <h3
                  style={{
                    margin: 0,
                    fontSize: '21px',
                  }}
                >
                  فتح شفت جديد
                </h3>

                <div
                  style={{
                    marginTop: '5px',
                    color: mutedColor,
                    fontSize: '13px',
                  }}
                >
                  عد الفلوس الموجودة في الدرج فعليًا
                </div>
              </div>

              <button
                type="button"
                data-escape-close="true"
                onClick={() => {
                  setModal(null);
                }}
                style={{
                  ...secondaryButtonStyle,
                  minWidth: '42px',
                  padding: 0,
                }}
              >
                ✕
              </button>
            </div>
            <div
              style={{
                marginTop: '18px',
                padding: '14px',
                borderRadius: '14px',
                background: isLight ? '#eff6ff' : '#172554',
                border: isLight ? '1px solid #bfdbfe' : '1px solid #1e40af',
              }}
            >
              <div
                style={{
                  fontSize: '13px',
                  color: mutedColor,
                }}
              >
                تاريخ الشفت
              </div>

              <strong
                style={{
                  display: 'block',
                  marginTop: '5px',
                  fontSize: '20px',
                }}
              >
                {openingPreview?.suggested_business_date || '—'}
              </strong>
            </div>

            {openingPreview?.has_previous_shift === false && (
              <div
                style={{
                  marginTop: '12px',
                  padding: '13px',
                  borderRadius: '12px',
                  background: isLight ? '#fff7ed' : '#431407',
                  border: isLight ? '1px solid #fdba74' : '1px solid #9a3412',
                  fontWeight: 800,
                  lineHeight: 1.7,
                }}
              >
                ⚠️ هذا أول شفت بالنظام. تأكد أن تاريخ ووقت الجهاز صحيحان قبل
                الفتح، لأن هذا التاريخ سيكون نقطة بداية تسلسل الشفتات.
              </div>
            )}

            {openingPreview?.requires_date_confirmation && (
              <div
                style={{
                  marginTop: '12px',
                  padding: '14px',
                  borderRadius: '14px',
                  background: isLight ? '#fff7ed' : '#431407',
                  border: isLight ? '1px solid #fb923c' : '1px solid #c2410c',
                }}
              >
                <div
                  style={{
                    fontWeight: 900,
                    lineHeight: 1.7,
                  }}
                >
                  يوجد فرق {openingPreview.business_date_gap_days} أيام عن آخر
                  شفت
                  {openingPreview.previous_continuity_date ||
                  openingPreview.previous_business_date
                    ? ` بتاريخ ${
                        openingPreview.previous_continuity_date ||
                        openingPreview.previous_business_date
                      }`
                    : ''}
                  .
                </div>

                <div
                  style={{
                    marginTop: '5px',
                    fontSize: '13px',
                    color: mutedColor,
                    lineHeight: 1.7,
                  }}
                >
                  إذا كان المحل مغلقًا خلال هذه المدة، أكّد التاريخ ببيانات
                  المدير.
                </div>

                {user?.role !== 'admin' && (
                  <>
                    <label
                      style={{
                        display: 'block',
                        marginTop: '14px',
                        fontWeight: 800,
                      }}
                    >
                      اسم مستخدم المدير
                    </label>

                    <input
                      type="text"
                      value={openingAdminUsername}
                      onChange={(event) =>
                        setOpeningAdminUsername(event.target.value)
                      }
                      autoComplete="username"
                      style={{
                        ...inputStyle,
                        marginTop: '7px',
                      }}
                    />
                  </>
                )}

                <label
                  style={{
                    display: 'block',
                    marginTop: '14px',
                    fontWeight: 800,
                  }}
                >
                  كلمة مرور المدير
                </label>

                <input
                  type="password"
                  value={openingAdminPassword}
                  onChange={(event) =>
                    setOpeningAdminPassword(event.target.value)
                  }
                  autoComplete="current-password"
                  style={{
                    ...inputStyle,
                    marginTop: '7px',
                  }}
                />
              </div>
            )}

            {user?.role === 'admin' && (
              <div
                style={{
                  marginTop: '22px',
                  padding: '14px',
                  borderRadius: '14px',
                  background: isLight ? '#f8fafc' : '#0f172a',
                }}
              >
                {openingPreview?.expected_opening_amount === null ? (
                  <div
                    style={{
                      color: mutedColor,
                    }}
                  >
                    {openingPreview?.has_previous_shift === false
                      ? 'أول شفت بالنظام — لا يوجد مبلغ تسليم سابق'
                      : 'يوجد شفت سابق — لا يوجد مبلغ تسليم مسجل'}
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        color: mutedColor,
                        fontSize: '13px',
                      }}
                    >
                      المبلغ المسلم من الشفت السابق
                    </div>

                    <strong
                      style={{
                        display: 'block',
                        marginTop: '5px',
                        fontSize: '20px',
                      }}
                    >
                      {money(openingPreview?.expected_opening_amount)}
                    </strong>
                  </>
                )}
              </div>
            )}
            <label
              style={{
                display: 'block',
                marginTop: '18px',
                fontWeight: 800,
              }}
            >
              المبلغ الموجود فعليًا في الدرج
            </label>

            <input
              autoFocus
              type="number"
              min="0"
              step="1"
              value={openingAmount}
              onChange={(event) => setOpeningAmount(event.target.value)}
              style={{
                ...inputStyle,
                marginTop: '8px',
              }}
            />

            {user?.role === 'admin' &&
              openingPreview?.expected_opening_amount !== null &&
              openingAmount.trim() !== '' &&
              Number.isFinite(Number(openingAmount)) && (
                <div
                  style={{
                    marginTop: '12px',

                    fontWeight: 800,
                  }}
                >
                  فرق الاستلام:{' '}
                  {money(
                    Number(openingAmount) -
                      Number(openingPreview?.expected_opening_amount || 0),
                  )}
                </div>
              )}

            <div
              className="shift-header-dialog-actions"
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '10px',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={() => setModal(null)}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void submitOpenShift()}
                style={primaryButtonStyle}
              >
                {busy ? 'جاري الفتح...' : 'فتح الشفت'}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === 'close' && openShift && (
        <div
          className="theme-modal-overlay shift-header-dialog-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '18px',
          }}
        >
          <div
            className="theme-modal-card shift-header-dialog shift-header-close-dialog"
            dir="rtl"
            style={{
              width: 'min(580px, 100%)',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '20px',
              padding: '22px',
              background: panelBackground,
              color: textColor,
              boxShadow: '0 24px 80px rgba(0,0,0,0.35)',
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
              <div>
                <h3
                  style={{
                    margin: 0,
                    fontSize: '21px',
                  }}
                >
                  إغلاق الشفت #{openShift.id}
                </h3>

                <div
                  style={{
                    marginTop: '5px',
                    color: mutedColor,
                    fontSize: '13px',
                  }}
                >
                  {openShift.opened_by_name}
                </div>
              </div>

              <button
                type="button"
                data-escape-close="true"
                onClick={() => {
                  setModal(null);
                }}
                style={{
                  ...secondaryButtonStyle,
                  minWidth: '42px',
                  padding: 0,
                }}
              >
                ✕
              </button>
            </div>

            {user?.role === 'admin' && closingPreview ? (
              <>
                <div
                  className="shift-header-summary-grid"
                  style={{
                    marginTop: '20px',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: '10px',
                  }}
                >
                  <SummaryBox
                    label="افتتاح الشفت"
                    value={money(closingPreview.opening_counted_amount)}
                    isLight={isLight}
                  />

                  <SummaryBox
                    label="دخول كاش"
                    value={money(closingPreview.cash_in)}
                    isLight={isLight}
                  />

                  <SummaryBox
                    label="خروج كاش"
                    value={money(closingPreview.cash_out)}
                    isLight={isLight}
                  />
                </div>

                <div
                  style={{
                    marginTop: '12px',
                    padding: '15px',
                    borderRadius: '14px',
                    background: isLight ? '#eff6ff' : '#172554',
                  }}
                >
                  <div
                    style={{
                      fontSize: '13px',
                      color: mutedColor,
                    }}
                  >
                    المفروض في الدرج
                  </div>

                  <strong
                    style={{
                      display: 'block',
                      marginTop: '4px',
                      fontSize: '24px',
                    }}
                  >
                    {money(closingPreview.expected_closing_amount)}
                  </strong>
                </div>

                {closingDifference !== null && (
                  <div
                    style={{
                      marginTop: '10px',
                      fontWeight: 900,
                      color:
                        Math.abs(closingDifference) <= 0.01
                          ? '#22c55e'
                          : closingDifference < 0
                            ? '#ef4444'
                            : '#f59e0b',
                    }}
                  >
                    {Math.abs(closingDifference) <= 0.01
                      ? 'الجرد مطابق'
                      : closingDifference < 0
                        ? `عجز ${money(Math.abs(closingDifference))}`
                        : `زيادة ${money(closingDifference)}`}
                  </div>
                )}
              </>
            ) : null}

            <label
              style={{
                display: 'block',
                marginTop: '18px',
                fontWeight: 800,
              }}
            >
              المبلغ الفعلي بعد العد
            </label>

            <input
              autoFocus
              type="number"
              min="0"
              step="1"
              value={closingAmount}
              onChange={(event) => setClosingAmount(event.target.value)}
              style={{
                ...inputStyle,
                marginTop: '8px',
              }}
            />

            <label
              style={{
                display: 'block',
                marginTop: '18px',
                fontWeight: 800,
              }}
            >
              المبلغ المتروك للشفت التالي
            </label>

            <input
              type="number"
              min="0"
              step="1"
              value={leftForNextShift}
              onChange={(event) => setLeftForNextShift(event.target.value)}
              style={{
                ...inputStyle,
                marginTop: '8px',
              }}
            />

            {safeTransferAmount !== null && safeTransferAmount >= 0 && (
              <div
                style={{
                  marginTop: '12px',
                  padding: '14px',
                  borderRadius: '14px',
                  background: isLight ? '#f0fdf4' : '#052e16',
                }}
              >
                سيتم توريد <strong>{money(safeTransferAmount)}</strong> إلى
                الخزنة الآمنة
              </div>
            )}

            {adminClosingOtherShift && (
              <>
                <label
                  style={{
                    display: 'block',
                    marginTop: '18px',
                    fontWeight: 800,
                  }}
                >
                  سبب إغلاق المدير للشفت
                </label>

                <textarea
                  value={closeReason}
                  onChange={(event) => setCloseReason(event.target.value)}
                  rows={3}
                  style={{
                    ...inputStyle,
                    height: 'auto',
                    resize: 'vertical',
                    paddingTop: '10px',
                    marginTop: '8px',
                  }}
                />
                <label
                  style={{
                    display: 'block',
                    marginTop: '18px',
                    fontWeight: 800,
                  }}
                >
                  كلمة مرور المدير
                </label>

                <input
                  type="password"
                  value={adminPassword}
                  onChange={(event) => setAdminPassword(event.target.value)}
                  autoComplete="current-password"
                  style={{
                    ...inputStyle,
                    marginTop: '8px',
                  }}
                />

                <div
                  style={{
                    marginTop: '16px',

                    padding: '14px',

                    borderRadius: '14px',

                    border: '1px solid rgba(239,68,68,0.40)',

                    background: isLight ? '#fef2f2' : 'rgba(127,29,29,0.20)',

                    display: 'grid',

                    gap: '10px',
                  }}
                >
                  <strong
                    style={{
                      color: '#f87171',
                    }}
                  >
                    إغلاق طارئ بدون جرد
                  </strong>

                  <div
                    style={{
                      fontSize: '12px',

                      lineHeight: 1.7,

                      color: mutedColor,
                    }}
                  >
                    استخدمه فقط لو صاحب الشفت غير متاح ولا يمكن عد الدرج الآن.
                    لن يتم تسجيل مبلغ جرد وهمي، وسيتم كشف الفرق عند افتتاح الشفت
                    التالي.
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitEmergencyForceClose()}
                    style={{
                      ...secondaryButtonStyle,

                      color: '#fca5a5',

                      border: '1px solid rgba(239,68,68,0.50)',

                      background: 'rgba(239,68,68,0.10)',
                    }}
                  >
                    {busy ? 'جاري الإغلاق...' : 'إغلاق الشفت طارئًا بدون جرد'}
                  </button>
                </div>
              </>
            )}

            <div
              className="shift-header-dialog-actions"
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '10px',
                marginTop: '22px',
              }}
            >
              <button
                type="button"
                onClick={() => setModal(null)}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void submitCloseShift()}
                style={{
                  ...primaryButtonStyle,
                  background: '#dc2626',
                }}
              >
                {busy ? 'جاري الإغلاق...' : 'تأكيد إغلاق الشفت'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function SummaryBox({
  label,
  value,
  isLight,
}: {
  label: string;
  value: string;
  isLight: boolean;
}) {
  return (
    <div
      style={{
        padding: '12px',
        borderRadius: '13px',
        background: isLight ? '#f8fafc' : '#0f172a',
      }}
    >
      <div
        style={{
          fontSize: '12px',
          color: '#94a3b8',
        }}
      >
        {label}
      </div>

      <strong
        style={{
          display: 'block',
          marginTop: '5px',
        }}
      >
        {value}
      </strong>
    </div>
  );
}
