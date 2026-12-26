import os from 'node:os';
import { createCriticalActivityLog } from './repositories/activity.repo';
import { parseStoredUtcTimestamp } from '../../shared/business-time';
import { getDb } from './db';
import { readSystemClockMs } from './system-clock';
import { getStoreDateKey } from '../../shared/business-time';
import {
  type ClockAnchor,
  forgetKnownClockEvents,
  keepClockAnchorAfterRestore,
  readClockAnchor,
  readUptimeMs,
  saveClockAnchor,
  traceClockSinceAnchor,
} from './system-clock-anchor';

/*
 * مزامنة Windows التلقائية بتحرك الساعة ثواني، وده طبيعي.
 * نفس السماح المستخدم للرجوع عن آخر وقت مسجل.
 */
const MAX_RUNTIME_DRIFT_MS = 2 * 60 * 1000;

const MAX_BACKWARD_MS = 2 * 60 * 1000;

const MAX_REFERENCE_FORWARD_STEP_MS = 36 * 60 * 60 * 1000;

const MAX_OPEN_SHIFT_FORWARD_STEP_MS = 24 * 60 * 60 * 1000;
/*
 * المنطقة الزمنية الثابتة للمتجر.
 *
 * تغيير Time Zone في Windows
 * لا يغيّر تاريخ الشفت.
 */
export { BUSINESS_TIME_ZONE } from '../../shared/business-time';

let runtimeWallAnchorMs = readSystemClockMs();

let runtimeMonotonicAnchorNs = process.hrtime.bigint();

let suspendedAt: {
  expectedWallMs: number;
  uptimeMs: number;
} | null = null;

type ClockLock = {
  message: string;
  /** آخر وقت مسجل، لو سبب الإيقاف إن الساعة أقدم منه. */
  referenceMs?: number;
  /** تعذر قياس الوقت الفعلي، فلا يمكن التأكد إن الساعة رجعت مظبوطة. */
  unverifiable?: boolean;
};

let clockLock: ClockLock | null = null;

/**
 * مراجعة الساعة مقابل آخر تشغيل للبرنامج.
 * undefined = لسه ما اتراجعتش، null = الساعة سليمة أو المدير اعتمدها.
 */
let clockBeforeStart: ClockAnchor | 'unknown' | null | undefined;

const RECOVERY_HINT =
  'لو الوقت اتغير بالغلط رجّعه للصحيح وكمّل شغلك، ولو الوقت الحالي هو الصحيح أعد تشغيل البرنامج والمدير يعتمد التوقيت.';

const CHANGED_BEFORE_START_MESSAGE =
  'ساعة الجهاز اتغيرت بعد آخر استخدام للبرنامج. رجّع الوقت الصحيح وكمّل شغلك، أو خلّي المدير يعتمد الوقت الحالي من زر «اعتماد التوقيت».';

const BEHIND_REFERENCE_MESSAGE =
  'ساعة الجهاز أقدم من آخر وقت مسجل في النظام. اضبط تاريخ ووقت الجهاز الصحيحين وكمّل شغلك.';

function isClockGuardBypassed() {
  return (
    process.env.VITEST === 'true' &&
    process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS === '1'
  );
}

function elapsedRuntimeMs() {
  return Number(process.hrtime.bigint() - runtimeMonotonicAnchorNs) / 1_000_000;
}

function getExpectedWallMs() {
  return runtimeWallAnchorMs + elapsedRuntimeMs();
}

function isBehindReference(referenceMs: number) {
  return readSystemClockMs() + MAX_BACKWARD_MS < referenceMs;
}

function lockBehindReference(referenceMs: number): never {
  clockLock = { message: BEHIND_REFERENCE_MESSAGE, referenceMs };

  throw new Error(BEHIND_REFERENCE_MESSAGE);
}

/**
 * يراجع الساعة مقابل الوقت الفعلي اللي عدى.
 * القفل بيتفك لوحده لما الساعة ترجع مظبوطة.
 */
function reviewRuntimeClock(lockMessage: string) {
  if (clockLock?.unverifiable) {
    return;
  }

  if (clockLock?.referenceMs !== undefined) {
    /*
     * الساعة كانت متأخرة واتصلحت: القفزة للأمام هنا
     * هي التصحيح نفسه، ونبدأ القياس من الوقت الجديد.
     */
    if (!isBehindReference(clockLock.referenceMs)) {
      clockLock = null;

      resetSystemClockRuntimeAnchor();
    }

    return;
  }

  if (
    Math.abs(readSystemClockMs() - getExpectedWallMs()) <= MAX_RUNTIME_DRIFT_MS
  ) {
    clockLock = null;

    resetSystemClockRuntimeAnchor();

    return;
  }

  clockLock ??= { message: `${lockMessage} ${RECOVERY_HINT}` };
}

/**
 * قفل البرنامج أو إعادة تشغيل الجهاز ما بيعتمدوش ساعة متغيرة.
 * بيرجع null لو الساعة سليمة، ولو اتصلحت بيكمل لوحده.
 */
function findClockChangeBeforeStart(): { expectedMs: number | null } | null {
  if (clockBeforeStart === undefined) {
    clockBeforeStart = traceClockSinceAnchor(MAX_RUNTIME_DRIFT_MS);
  }

  if (clockBeforeStart === null) {
    return null;
  }

  if (clockBeforeStart === 'unknown') {
    return { expectedMs: null };
  }

  const expectedMs =
    clockBeforeStart.wallMs + readUptimeMs() - clockBeforeStart.uptimeMs;

  if (Math.abs(readSystemClockMs() - expectedMs) > MAX_RUNTIME_DRIFT_MS) {
    return { expectedMs };
  }

  trustCurrentClock();

  return null;
}

function trustCurrentClock() {
  clockBeforeStart = null;
  clockLock = null;

  forgetKnownClockEvents();

  resetSystemClockRuntimeAnchor();
}

export function markSystemClockChangedByWindows() {
  if (isClockGuardBypassed()) {
    return;
  }

  /*
   * أثناء Sleep / Resume نسيب
   * handleSystemResume هو المسؤول
   * عن مراجعة الساعة وإعادة ضبط الـAnchor.
   *
   * Windows قد يرسل WM_TIMECHANGE
   * أثناء الاستيقاظ أو المزامنة التلقائية.
   */
  if (suspendedAt !== null) {
    return;
  }

  /*
   * مجرد وصول WM_TIMECHANGE لا يعني
   * أن المستخدم غيّر الساعة فعليًا.
   *
   * Windows قد يرسل الرسالة عند
   * Time Sync أو تغيير Time Zone.
   */
  reviewRuntimeClock(
    'تم اكتشاف تغيير في تاريخ أو وقت الجهاز أثناء تشغيل البرنامج.',
  );
}

export function getLocalBusinessDate() {
  return getStoreDateKey(readSystemClockMs());
}

export function resetSystemClockRuntimeAnchor() {
  runtimeWallAnchorMs = readSystemClockMs();

  runtimeMonotonicAnchorNs = process.hrtime.bigint();
}

export function markSystemSuspended() {
  if (isClockGuardBypassed() || suspendedAt !== null) {
    return;
  }

  /*
   * Check the runtime clock before taking a suspend
   * snapshot, so an existing jump cannot be hidden.
   */
  markSystemClockChangedByWindows();

  suspendedAt = {
    expectedWallMs: getExpectedWallMs(),
    uptimeMs: os.uptime() * 1000,
  };
}

export function handleSystemResume() {
  if (isClockGuardBypassed()) {
    suspendedAt = null;

    resetSystemClockRuntimeAnchor();

    return;
  }

  const snapshot = suspendedAt;

  if (snapshot === null) {
    markSystemClockChangedByWindows();

    return;
  }

  suspendedAt = null;

  /*
   * Windows system uptime includes sleep/hibernate, so it
   * tells what the wall clock should read after waking up.
   */
  const uptimeElapsedMs = os.uptime() * 1000 - snapshot.uptimeMs;

  if (!Number.isFinite(uptimeElapsedMs) || uptimeElapsedMs < 0) {
    clockLock = {
      message:
        'تعذر التحقق من ساعة الجهاز بعد استيقاظه. اضبط التاريخ والوقت الصحيحين ثم أعد تشغيل البرنامج.',
      unverifiable: true,
    };

    return;
  }

  runtimeWallAnchorMs = snapshot.expectedWallMs + uptimeElapsedMs;

  runtimeMonotonicAnchorNs = process.hrtime.bigint();

  reviewRuntimeClock(
    'تم اكتشاف تغيير غير طبيعي في ساعة الجهاز أثناء تعليق الجهاز أو استيقاظه.',
  );
}

function saveSystemClockReference(epochMs: number) {
  const db = getDb();

  db.prepare(
    `
    INSERT INTO app_settings (
      key,
      value
    )

    VALUES (
      'system_clock_last_seen_epoch_ms',
      ?
    )

    ON CONFLICT(key)
    DO UPDATE SET
      value = excluded.value
    `,
  ).run(String(epochMs));
}

export function confirmSystemClockReference() {
  if (isClockGuardBypassed()) {
    return;
  }

  saveClockAnchor(readSystemClockMs());
}

export function assertRuntimeSystemClockStable() {
  if (isClockGuardBypassed()) {
    return;
  }

  reviewRuntimeClock(
    'تم اكتشاف تغيير غير طبيعي في ساعة أو تاريخ الجهاز أثناء تشغيل البرنامج.',
  );

  if (clockLock) {
    throw new Error(clockLock.message);
  }
}

type OpenShiftClockApproval = {
  /** الساعة اتغيرت، أو مجرد وقت طويل عدى والشفت مفتوح. */
  reason: 'clock_changed' | 'long_gap';
  shift_id: number | null;
  business_date: string | null;
  /** الوقت المفروض دلوقتي، لو معروف. */
  expected_epoch_ms: number | null;
  previous_reference_ms: number;
  current_epoch_ms: number;
};

export function readClockReference(): number | null {
  readClockAnchor();

  const row = getDb()
    .prepare(
      `
    SELECT value
    FROM app_settings
    WHERE key = 'system_clock_last_seen_epoch_ms'
  `,
    )
    .get() as { value: string } | undefined;

  if (!row?.value?.trim()) {
    return null;
  }

  const value = Number(row.value);

  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Restoring historical data must not roll back
 * the saved clock security reference.
 *
 * Never approve the current Windows time here.
 */
export function preserveSystemClockReference(
  previousReference: number | null,
): void {
  keepClockAnchorAfterRestore();

  if (
    previousReference === null ||
    !Number.isFinite(previousReference) ||
    previousReference <= 0
  ) {
    return;
  }

  const restoredReference = readClockReference();

  if (restoredReference === null || previousReference > restoredReference) {
    saveSystemClockReference(previousReference);
  }
}

export function getOpenShiftClockApproval(): OpenShiftClockApproval | null {
  if (isClockGuardBypassed()) {
    return null;
  }

  const change = findClockChangeBeforeStart();

  if (!change) {
    assertRuntimeSystemClockStable();
  }

  const db = getDb();
  const now = readSystemClockMs();

  const shift = db
    .prepare(
      `
    SELECT
      id,
      opened_at,
      COALESCE(
        NULLIF(business_date, ''),
        erp_business_date(opened_at)
      ) AS business_date
    FROM cash_shifts
    WHERE status = 'open'
    ORDER BY id DESC
    LIMIT 1
  `,
    )
    .get() as
    | {
        id: number;
        opened_at: string;
        business_date: string;
      }
    | undefined;

  if (!shift && !change) {
    return null;
  }

  const saved = readClockReference();
  const opened = shift ? parseStoredUtcTimestamp(shift.opened_at) : null;

  const previous = saved ?? opened;

  if (previous === null) {
    throw new Error('تعذر التحقق من المرجع الزمني للشفت المفتوح');
  }

  if (isBehindReference(previous)) {
    lockBehindReference(previous);
  }

  if (!change && now - previous <= MAX_OPEN_SHIFT_FORWARD_STEP_MS) {
    return null;
  }

  return {
    reason: change ? 'clock_changed' : 'long_gap',
    shift_id: shift?.id ?? null,
    business_date: shift?.business_date ?? null,
    expected_epoch_ms: change?.expectedMs ?? null,
    previous_reference_ms: previous,
    current_epoch_ms: now,
  };
}

export function approveOpenShiftClock(
  actorId: number,
  approvedBy: number,
  expectedShiftId: number | null,
  expectedReferenceMs: number,
  expectedEpochMs: number,
) {
  const db = getDb();

  const result = db.transaction(() => {
    const pending = getOpenShiftClockApproval();

    if (!pending) {
      throw new Error('لا يوجد اعتماد توقيت مطلوب');
    }

    if (
      pending.shift_id !== expectedShiftId ||
      pending.previous_reference_ms !== expectedReferenceMs ||
      Math.abs(pending.current_epoch_ms - expectedEpochMs) > 5 * 60 * 1000
    ) {
      throw new Error('تغيرت بيانات الاعتماد. أعد فتح نافذة اعتماد التوقيت');
    }

    const admin = db
      .prepare(
        `
      SELECT id
      FROM users
      WHERE id = ?
        AND role = 'admin'
        AND is_active = 1
    `,
      )
      .get(approvedBy);

    if (!admin) {
      throw new Error('موافقة المدير غير صالحة');
    }

    createCriticalActivityLog({
      user_id: actorId,
      approved_by: approvedBy,
      action: 'cash_shift_clock_approved',
      entity: 'cash_shift',
      entity_id: pending.shift_id,
      details: JSON.stringify({
        reason: pending.reason,
        expected_at:
          pending.expected_epoch_ms === null
            ? null
            : new Date(pending.expected_epoch_ms).toISOString(),
        shift_id: pending.shift_id,
        business_date: pending.business_date,
        previous_reference_at: new Date(
          pending.previous_reference_ms,
        ).toISOString(),
        approved_reference_at: new Date(pending.current_epoch_ms).toISOString(),
      }),
    });

    // الاعتماد بيشمل كل تغيير حصل لحد دلوقتي.
    forgetKnownClockEvents();
    saveClockAnchor(pending.current_epoch_ms);

    return { ok: true };
  })();

  trustCurrentClock();

  return result;
}

export function assertSystemClockStable() {
  if (isClockGuardBypassed()) {
    return;
  }

  const pending = getOpenShiftClockApproval();

  if (pending) {
    throw new Error(
      pending.reason === 'clock_changed'
        ? CHANGED_BEFORE_START_MESSAGE
        : 'يلزم اعتماد المدير لتوقيت الجهاز قبل استكمال الشفت المفتوح',
    );
  }

  const nowMs = readSystemClockMs();

  const db = getDb();

  const previous = db
    .prepare(
      `
      SELECT value

      FROM app_settings

      WHERE key =
        'system_clock_last_seen_epoch_ms'

      LIMIT 1
      `,
    )
    .get() as
    | {
        value: string;
      }
    | undefined;

  const previousMs = Number(previous?.value);

  /*
   * مفيش Reference لسه:
   *
   * ما نعتمدش وقت الجهاز تلقائيًا.
   * أول شفت ناجح هو اللي يثبت
   * أول Reference.
   */
  if (!Number.isFinite(previousMs)) {
    return;
  }

  if (isBehindReference(previousMs)) {
    lockBehindReference(previousMs);
  }

  const forwardStepMs = nowMs - previousMs;

  /*
   * الحركة الطبيعية للأمام
   * نحدث معها الـReference.
   *
   * القفزة الكبيرة للأمام لا نعتمدها
   * هنا؛ فتح الشفت هو اللي سيطلب
   * تأكيد المدير أولًا.
   */
  if (forwardStepMs >= 0 && forwardStepMs <= MAX_REFERENCE_FORWARD_STEP_MS) {
    saveClockAnchor(nowMs);
  }
}
