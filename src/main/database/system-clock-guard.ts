import os from 'node:os';
import { createCriticalActivityLog } from './repositories/activity.repo';
import { parseStoredUtcTimestamp } from '../../shared/business-time';
import { getDb } from './db';
import { getStoreDateKey } from '../../shared/business-time';

const MAX_RUNTIME_DRIFT_MS = 10 * 1000;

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

let runtimeWallAnchorMs = Date.now();

let runtimeMonotonicAnchorNs = process.hrtime.bigint();

let suspendedAt: {
  wallMs: number;
  uptimeMs: number;
} | null = null;

let clockLockedMessage: string | null = null;

function isClockGuardBypassed() {
  return (
    process.env.VITEST === 'true' &&
    process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS === '1'
  );
}

function elapsedRuntimeMs() {
  return Number(process.hrtime.bigint() - runtimeMonotonicAnchorNs) / 1_000_000;
}

function getRuntimeClockDriftMs() {
  const expectedWallMs = runtimeWallAnchorMs + elapsedRuntimeMs();

  return Date.now() - expectedWallMs;
}

function lockClock(message: string) {
  clockLockedMessage =
    String(message || '').trim() ||
    'تم إيقاف العمليات المالية بسبب مشكلة في ساعة الجهاز';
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

  const runtimeDriftMs = getRuntimeClockDriftMs();

  /*
   * مجرد وصول WM_TIMECHANGE لا يعني
   * أن المستخدم غيّر الساعة فعليًا.
   *
   * Windows قد يرسل الرسالة عند
   * Time Sync أو تغيير Time Zone.
   */
  if (Math.abs(runtimeDriftMs) <= MAX_RUNTIME_DRIFT_MS) {
    resetSystemClockRuntimeAnchor();

    return;
  }

  lockClock(
    'تم اكتشاف تغيير في تاريخ أو وقت الجهاز أثناء تشغيل البرنامج. اضبط التاريخ والوقت الصحيحين ثم أعد تشغيل البرنامج.',
  );
}

export function getLocalBusinessDate() {
  return getStoreDateKey(Date.now());
}

export function resetSystemClockRuntimeAnchor() {
  runtimeWallAnchorMs = Date.now();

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
    wallMs: Date.now(),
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

  const now = Date.now();

  const currentUptimeMs = os.uptime() * 1000;

  const wallElapsedMs = now - snapshot.wallMs;

  const uptimeElapsedMs = currentUptimeMs - snapshot.uptimeMs;

  /*
   * Existing hard locks must never be cleared
   * by a suspend/resume event.
   */
  if (clockLockedMessage) {
    return;
  }

  if (now + MAX_BACKWARD_MS < snapshot.wallMs) {
    lockClock(
      'تم اكتشاف رجوع ساعة الجهاز للخلف أثناء تعليق الجهاز. اضبط وقت الجهاز الصحيح ثم أعد تشغيل البرنامج.',
    );

    return;
  }

  /*
   * Windows system uptime includes sleep/hibernate.
   * Compare real elapsed time with wall-clock elapsed
   * time before resetting the runtime anchor.
   */
  const driftMs = wallElapsedMs - uptimeElapsedMs;

  if (
    !Number.isFinite(uptimeElapsedMs) ||
    uptimeElapsedMs < 0 ||
    Math.abs(driftMs) > MAX_RUNTIME_DRIFT_MS
  ) {
    lockClock(
      'تم اكتشاف تغيير غير طبيعي في ساعة الجهاز أثناء تعليق الجهاز أو استيقاظه. اضبط التاريخ والوقت الصحيحين ثم أعد تشغيل البرنامج.',
    );

    return;
  }

  resetSystemClockRuntimeAnchor();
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

  saveSystemClockReference(Date.now());
}

export function assertRuntimeSystemClockStable() {
  if (isClockGuardBypassed()) {
    return;
  }

  if (clockLockedMessage) {
    throw new Error(clockLockedMessage);
  }

  const runtimeDriftMs = getRuntimeClockDriftMs();

  if (Math.abs(runtimeDriftMs) > MAX_RUNTIME_DRIFT_MS) {
    lockClock(
      'تم اكتشاف تغيير غير طبيعي في ساعة أو تاريخ الجهاز أثناء تشغيل البرنامج. اضبط تاريخ ووقت الجهاز الصحيحين ثم أعد تشغيل البرنامج.',
    );

    throw new Error(clockLockedMessage!);
  }
}

type OpenShiftClockApproval = {
  shift_id: number;
  business_date: string;
  previous_reference_ms: number;
  current_epoch_ms: number;
};

export function readClockReference(): number | null {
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

  assertRuntimeSystemClockStable();

  const db = getDb();
  const now = Date.now();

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

  if (!shift) {
    return null;
  }

  const saved = readClockReference();
  const opened = parseStoredUtcTimestamp(shift.opened_at);

  const previous = saved ?? opened;

  if (previous === null) {
    throw new Error('تعذر التحقق من المرجع الزمني للشفت المفتوح');
  }

  if (now + MAX_BACKWARD_MS < previous) {
    lockClock(
      'ساعة الجهاز أقدم من آخر وقت مسجل في النظام. اضبط التاريخ والوقت ثم أعد تشغيل البرنامج.',
    );

    throw new Error(clockLockedMessage!);
  }

  if (now - previous <= MAX_OPEN_SHIFT_FORWARD_STEP_MS) {
    return null;
  }

  return {
    shift_id: shift.id,
    business_date: shift.business_date,
    previous_reference_ms: previous,
    current_epoch_ms: now,
  };
}

export function approveOpenShiftClock(
  actorId: number,
  approvedBy: number,
  expectedShiftId: number,
  expectedReferenceMs: number,
  expectedEpochMs: number,
) {
  assertRuntimeSystemClockStable();

  const db = getDb();

  return db.transaction(() => {
    const pending = getOpenShiftClockApproval();

    if (!pending) {
      throw new Error('لا يوجد اعتماد توقيت مطلوب للشفت الحالي');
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
        shift_id: pending.shift_id,
        business_date: pending.business_date,
        previous_reference_at: new Date(
          pending.previous_reference_ms,
        ).toISOString(),
        approved_reference_at: new Date(pending.current_epoch_ms).toISOString(),
      }),
    });

    saveSystemClockReference(pending.current_epoch_ms);

    return { ok: true };
  })();
}

export function assertSystemClockStable() {
  if (isClockGuardBypassed()) {
    return;
  }

  assertRuntimeSystemClockStable();

  const pending = getOpenShiftClockApproval();

  if (pending) {
    throw new Error(
      'يلزم اعتماد المدير لتوقيت الجهاز قبل استكمال الشفت المفتوح',
    );
  }

  const nowMs = Date.now();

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

  if (nowMs + MAX_BACKWARD_MS < previousMs) {
    lockClock(
      'ساعة الجهاز أقدم من آخر وقت مسجل في النظام. اضبط تاريخ ووقت الجهاز الصحيحين ثم أعد تشغيل البرنامج.',
    );

    throw new Error(clockLockedMessage!);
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
    saveSystemClockReference(nowMs);
  }
}
