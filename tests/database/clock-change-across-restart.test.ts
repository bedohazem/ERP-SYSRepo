import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-20T12:00:00Z');
const UPTIME = 5 * HOUR;

type WindowsEvent = {
  id: number;
  oldMs: number;
  newMs: number;
  hardwareSync: boolean;
};

let windowsEvents: WindowsEvent[] | null = null;

const moved = (id: number, byMs: number): WindowsEvent => ({
  id,
  oldMs: 0,
  newMs: byMs,
  hardwareSync: false,
});

vi.mock(
  import('../../src/main/database/windows-clock-events'),
  async (load) => ({
    ...(await load()),
    readWindowsClockEvents: () => windowsEvents,
  }),
);

const CHANGED = 'ساعة الجهاز اتغيرت بعد آخر استخدام للبرنامج';

describe('clock changed while the app was closed', () => {
  let closeDb = () => {};

  function setDevice(wallMs: number, uptimeMs: number) {
    vi.spyOn(Date, 'now').mockReturnValue(wallMs);
    vi.spyOn(os, 'uptime').mockReturnValue(uptimeMs / 1000);
  }

  async function startApp() {
    closeDb();
    vi.resetModules();

    const db = await import('../../src/main/database/db');
    closeDb = db.closeDb;

    return {
      db: db.getDb(),
      guard: await import('../../src/main/database/system-clock-guard'),
    };
  }

  beforeEach(async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;
    // تغيير قديم اتراجع قبل كده.
    windowsEvents = [moved(1, 5 * HOUR)];
    setDevice(START, UPTIME);

    const { guard, db } = await startApp();
    db.exec("DELETE FROM app_settings WHERE key LIKE 'system_clock_%'");
    db.exec(
      "DELETE FROM activity_logs WHERE action = 'cash_shift_clock_approved'",
    );
    guard.confirmSystemClockReference();
  });

  afterEach(() => {
    process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS = '1';
    vi.restoreAllMocks();
    closeDb();
  });

  it.each([
    ['forward', 10 * MINUTE, HOUR],
    // أحدث من آخر وقت مسجل، بس أقدم من الوقت الحقيقي بيوم كامل.
    ['back to an older day', 30 * HOUR, -24 * HOUR],
  ])(
    'refuses to work after a restart with a clock moved %s',
    async (_n, elapsed, movedBy) => {
      setDevice(START + elapsed + movedBy, UPTIME + elapsed);

      let { guard } = await startApp();
      expect(() => guard.assertSystemClockStable()).toThrow(CHANGED);

      // تكرار إعادة التشغيل ما بيعتمدش الوقت.
      ({ guard } = await startApp());
      expect(() => guard.assertSystemClockStable()).toThrow(CHANGED);

      expect(guard.getOpenShiftClockApproval()).toMatchObject({
        reason: 'clock_changed',
        expected_epoch_ms: START + elapsed,
        current_epoch_ms: START + elapsed + movedBy,
      });

      // رجوع الوقت الصحيح بيكمل من غير مدير ومن غير إعادة تشغيل.
      setDevice(START + elapsed, UPTIME + elapsed);
      expect(() => guard.assertSystemClockStable()).not.toThrow();
    },
  );

  it('opens normally when the clock was not touched', async () => {
    setDevice(START + 60 * HOUR, UPTIME + 60 * HOUR);

    const { guard } = await startApp();
    expect(() => guard.assertSystemClockStable()).not.toThrow();
  });

  it('continues on the new time once an administrator approves it', async () => {
    const now = START + 2 * HOUR;
    setDevice(now, UPTIME + HOUR);

    let { guard, db } = await startApp();

    const pending = guard.getOpenShiftClockApproval()!;
    const approve = (admin: number) =>
      guard.approveOpenShiftClock(
        1,
        admin,
        pending.shift_id,
        pending.previous_reference_ms,
        pending.current_epoch_ms,
      );

    expect(() => approve(999999)).toThrow('موافقة المدير غير صالحة');
    expect(() => guard.assertSystemClockStable()).toThrow(CHANGED);

    expect(approve(1)).toEqual({ ok: true });
    expect(() => guard.assertSystemClockStable()).not.toThrow();

    const log = db
      .prepare(
        "SELECT details FROM activity_logs WHERE action = 'cash_shift_clock_approved'",
      )
      .pluck()
      .get() as string;
    expect(JSON.parse(log)).toMatchObject({
      reason: 'clock_changed',
      expected_at: new Date(START + HOUR).toISOString(),
      approved_reference_at: new Date(now).toISOString(),
    });

    ({ guard } = await startApp());
    expect(() => guard.assertSystemClockStable()).not.toThrow();
  });

  it('does not ask again after the approved time and a device restart', async () => {
    windowsEvents = [moved(2, HOUR), moved(1, 5 * HOUR)];
    setDevice(START + 2 * HOUR, UPTIME + HOUR);

    let { guard } = await startApp();
    const pending = guard.getOpenShiftClockApproval()!;
    guard.approveOpenShiftClock(
      1,
      1,
      pending.shift_id,
      pending.previous_reference_ms,
      pending.current_epoch_ms,
    );

    setDevice(START + 12 * HOUR, MINUTE);
    ({ guard } = await startApp());
    expect(() => guard.assertSystemClockStable()).not.toThrow();
  });

  describe('after the device itself restarted', () => {
    it('opens normally after hours without power', async () => {
      setDevice(START + 12 * HOUR, MINUTE);

      const { guard } = await startApp();
      expect(() => guard.assertSystemClockStable()).not.toThrow();
    });

    it('opens normally when Windows events cannot be read', async () => {
      windowsEvents = null;
      setDevice(START + 12 * HOUR, MINUTE);

      const { guard } = await startApp();
      expect(() => guard.assertSystemClockStable()).not.toThrow();
    });

    it('refuses a clock that Windows recorded as moved', async () => {
      windowsEvents = [moved(2, HOUR), moved(1, 5 * HOUR)];
      setDevice(START + 2 * HOUR, MINUTE);

      const { guard } = await startApp();
      expect(() => guard.assertSystemClockStable()).toThrow(CHANGED);

      setDevice(START + HOUR + MINUTE, 2 * MINUTE);
      expect(() => guard.assertSystemClockStable()).not.toThrow();
    });

    it('refuses a clock older than the time the device has been running', async () => {
      setDevice(START + 10 * MINUTE, 3 * HOUR);

      const { guard } = await startApp();
      expect(() => guard.assertSystemClockStable()).toThrow(CHANGED);
      expect(guard.getOpenShiftClockApproval()).toMatchObject({
        expected_epoch_ms: null,
      });
    });
  });

  it('does not trust measurements from a restored backup', async () => {
    const { guard, db } = await startApp();
    const reference = guard.readClockReference();

    db.prepare(
      "UPDATE app_settings SET value = ? WHERE key = 'system_clock_last_seen_uptime_ms'",
    ).run(JSON.stringify({ wallMs: START - 90 * HOUR, uptimeMs: 1 }));

    guard.preserveSystemClockReference(reference);

    expect(() => guard.assertSystemClockStable()).not.toThrow();
  });
});
