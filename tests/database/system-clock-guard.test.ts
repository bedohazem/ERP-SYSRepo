import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('system clock guard', () => {
  afterEach(async () => {
    process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS = '1';

    vi.restoreAllMocks();

    vi.resetModules();

    const { closeDb, getDb } = await import('../../src/main/database/db');

    // القاعدة مشتركة بين الاختبارات، وكل واحد بيبدأ بوقت مختلف.
    getDb()
      .prepare(
        "DELETE FROM app_settings WHERE key = 'system_clock_last_seen_uptime_ms'",
      )
      .run();

    closeDb();
  });

  it.each([
    {
      name: 'normal two-hour sleep',
      sleepMs: 2 * 60 * 60 * 1000,
      adjustmentMs: 0,
      shouldLock: false,
    },
    {
      name: 'normal two-day hibernation',
      sleepMs: 48 * 60 * 60 * 1000,
      adjustmentMs: 0,
      shouldLock: false,
    },
    {
      name: 'small clock synchronization',
      sleepMs: 60 * 60 * 1000,
      adjustmentMs: 2000,
      shouldLock: false,
    },
    {
      name: 'late clock synchronization',
      sleepMs: 60 * 60 * 1000,
      adjustmentMs: -90 * 1000,
      shouldLock: false,
    },
    {
      name: 'forward jump during sleep',
      sleepMs: 2 * 60 * 60 * 1000,
      adjustmentMs: 60 * 60 * 1000,
      shouldLock: true,
    },
    {
      name: 'backward adjustment during sleep',
      sleepMs: 2 * 60 * 60 * 1000,
      adjustmentMs: -60 * 60 * 1000,
      shouldLock: true,
    },
    {
      name: 'major backward clock rollback',
      sleepMs: 60 * 1000,
      adjustmentMs: -60 * 60 * 1000,
      shouldLock: true,
    },
  ])('validates clock continuity after $name', async (scenario) => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const start = Date.parse('2026-12-10T12:00:00Z');

    const initialUptime = 100000;

    const now = vi.spyOn(Date, 'now').mockReturnValue(start);

    const uptime = vi.spyOn(os, 'uptime').mockReturnValue(initialUptime);

    vi.resetModules();

    const clock = await import('../../src/main/database/system-clock-guard');

    expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();

    clock.markSystemSuspended();

    now.mockReturnValue(start + scenario.sleepMs + scenario.adjustmentMs);

    uptime.mockReturnValue(initialUptime + scenario.sleepMs / 1000);

    clock.handleSystemResume();

    if (scenario.shouldLock) {
      expect(() => clock.assertRuntimeSystemClockStable()).toThrow();

      /*
       * A later notification must not clear
       * the detected clock violation.
       */
      clock.markSystemClockChangedByWindows();

      expect(() => clock.assertRuntimeSystemClockStable()).toThrow();
    } else {
      expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();
    }
  });

  async function loadGuard(start: number) {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const now = vi.spyOn(Date, 'now').mockReturnValue(start);

    vi.resetModules();

    const clock = await import('../../src/main/database/system-clock-guard');

    return { now, clock };
  }

  it.each([15_000, -15_000, 110_000, -110_000])(
    'keeps selling after Windows syncs the clock by %i ms',
    async (stepMs) => {
      const start = Date.parse('2026-12-10T12:00:00Z');
      const { now, clock } = await loadGuard(start);

      now.mockReturnValue(start + stepMs);

      expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();

      clock.markSystemClockChangedByWindows();

      expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();
    },
  );

  it('notices a jump that Date.now has not caught up with yet', async () => {
    const start = Date.parse('2026-12-10T12:00:00Z');
    let deviceClock = start;

    vi.doMock('../../src/main/database/system-clock', () => ({
      readSystemClockMs: () => deviceClock,
    }));

    try {
      const { clock } = await loadGuard(start);

      expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();

      deviceClock = start + 60 * 60 * 1000;
      expect(() => clock.assertRuntimeSystemClockStable()).toThrow(
        'تم اكتشاف تغيير',
      );

      deviceClock = start;
      expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();
    } finally {
      vi.doMock('../../src/main/database/system-clock', () => ({
        readSystemClockMs: () => Date.now(),
      }));
    }
  });

  it('unlocks by itself only once a jumped clock is put back', async () => {
    const start = Date.parse('2026-12-10T12:00:00Z');
    const { now, clock } = await loadGuard(start);

    now.mockReturnValue(start + 60 * 60 * 1000);
    clock.markSystemClockChangedByWindows();
    expect(() => clock.assertRuntimeSystemClockStable()).toThrow();

    // ترجيع ناقص لسه غلط.
    now.mockReturnValue(start + 30 * 60 * 1000);
    clock.markSystemClockChangedByWindows();
    expect(() => clock.assertRuntimeSystemClockStable()).toThrow();

    now.mockReturnValue(start + 1000);
    expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();
  });

  it('measures the real time across sleep for a clock that jumped before it', async () => {
    const start = Date.parse('2026-12-10T12:00:00Z');
    const uptime = vi.spyOn(os, 'uptime').mockReturnValue(100_000);
    const { now, clock } = await loadGuard(start);

    now.mockReturnValue(start + 3_600_000);
    clock.markSystemSuspended();
    uptime.mockReturnValue(107_200);
    now.mockReturnValue(start + 3_600_000 + 7_200_000);
    clock.handleSystemResume();
    expect(() => clock.assertRuntimeSystemClockStable()).toThrow();

    now.mockReturnValue(start + 7_200_000);
    expect(() => clock.assertRuntimeSystemClockStable()).not.toThrow();
  });

  it('stays locked when the time spent asleep cannot be measured', async () => {
    const start = Date.parse('2026-12-10T12:00:00Z');
    const uptime = vi.spyOn(os, 'uptime').mockReturnValue(100_000);
    const { clock } = await loadGuard(start);

    clock.markSystemSuspended();
    uptime.mockReturnValue(50);
    clock.handleSystemResume();

    expect(() => clock.assertRuntimeSystemClockStable()).toThrow(
      'أعد تشغيل البرنامج',
    );
  });

  it('continues without a restart after a late clock is corrected', async () => {
    const real = Date.parse('2026-12-10T12:00:00Z');
    const { now, clock } = await loadGuard(real - 5 * 365 * 86_400_000);
    const dbModule = await import('../../src/main/database/db');

    const setReference = (value: number) =>
      dbModule
        .getDb()
        .prepare(
          `INSERT INTO app_settings (key, value)
           VALUES ('system_clock_last_seen_epoch_ms', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(String(value));

    dbModule.getDb();
    dbModule.resetDatabaseData();
    setReference(real - 3_600_000);

    expect(() => clock.assertSystemClockStable()).toThrow('أقدم من آخر وقت');

    // تصحيح ناقص، ثم الوقت الصحيح.
    now.mockReturnValue(real - 86_400_000);
    clock.markSystemClockChangedByWindows();
    expect(() => clock.assertSystemClockStable()).toThrow('أقدم من آخر وقت');

    now.mockReturnValue(real);
    clock.markSystemClockChangedByWindows();
    expect(() => clock.assertSystemClockStable()).not.toThrow();
    expect(clock.readClockReference()).toBe(real);

    // الرجوع خطوة خطوة بيقف عند دقيقتين من آخر وقت مسجل.
    now.mockReturnValue(real - 100_000);
    expect(() => clock.assertSystemClockStable()).not.toThrow();
    now.mockReturnValue(real - 200_000);
    expect(() => clock.assertSystemClockStable()).toThrow('أقدم من آخر وقت');
  }, 30_000);

  it('does not hide a clock jump immediately before suspend', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const start = Date.parse('2026-12-10T12:00:00Z');

    const now = vi.spyOn(Date, 'now').mockReturnValue(start);

    const uptime = vi.spyOn(os, 'uptime').mockReturnValue(100000);

    vi.resetModules();

    const clock = await import('../../src/main/database/system-clock-guard');

    now.mockReturnValue(start + 3600000);

    clock.markSystemSuspended();

    now.mockReturnValue(start + 7200000);

    uptime.mockReturnValue(103600);

    clock.handleSystemResume();

    expect(() => clock.assertRuntimeSystemClockStable()).toThrow();
  });

  it('requires approval after a large forward gap with an open shift', async () => {
    const before = Date.parse('2026-12-10T12:00:00Z');

    const now = before + 48 * 60 * 60 * 1000;

    vi.spyOn(Date, 'now').mockReturnValue(now);

    vi.resetModules();

    const dbModule = await import('../../src/main/database/db');

    const shifts =
      await import('../../src/main/database/repositories/cash-shifts.repo');

    const guard = await import('../../src/main/database/system-clock-guard');

    dbModule.resetDatabaseData();

    const shift = shifts.openCashShift({
      opened_by: 1,
      opening_counted_amount: 0,
    });

    const db = dbModule.getDb();

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        opened_at = '2026-12-10 12:00:00',
        business_date = '2026-12-10'
      WHERE id = ?
    `,
    ).run(shift.id);

    db.prepare(
      `
      INSERT INTO app_settings (key, value)
      VALUES (
        'system_clock_last_seen_epoch_ms',
        ?
      )
      ON CONFLICT(key)
      DO UPDATE SET value = excluded.value
    `,
    ).run(String(before));

    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const pending = guard.getOpenShiftClockApproval();

    expect(pending).toMatchObject({
      shift_id: shift.id,
      business_date: '2026-12-10',
      previous_reference_ms: before,
    });

    expect(() => guard.assertSystemClockStable()).toThrow();

    expect(() =>
      shifts.closeCashShift({
        shift_id: shift.id,
        closed_by: 1,
        closing_counted_amount: 0,
        left_for_next_shift: 0,
      }),
    ).toThrow();

    expect(() =>
      guard.approveOpenShiftClock(1, 999999, shift.id, before, now),
    ).toThrow();

    expect(() =>
      guard.approveOpenShiftClock(1, 1, shift.id + 1, before, now),
    ).toThrow();

    expect(() => guard.assertSystemClockStable()).toThrow();

    expect(guard.approveOpenShiftClock(1, 1, shift.id, before, now)).toEqual({
      ok: true,
    });

    expect(guard.getOpenShiftClockApproval()).toBeNull();

    expect(() => guard.assertSystemClockStable()).not.toThrow();

    expect(shifts.getCashShiftById(shift.id)).toMatchObject({
      status: 'open',
      business_date: '2026-12-10',
      opened_at: '2026-12-10 12:00:00',
    });

    expect(
      db
        .prepare(
          `
        SELECT user_id, approved_by, entity_id
        FROM activity_logs
        WHERE action = 'cash_shift_clock_approved'
      `,
        )
        .get(),
    ).toEqual({
      user_id: 1,
      approved_by: 1,
      entity_id: shift.id,
    });

    expect(() =>
      guard.approveOpenShiftClock(1, 1, shift.id, before, now),
    ).toThrow();

    dbModule.closeDb();
  }, 30000);

  it.each([
    { elapsed: 23 * 60 * 60 * 1000, required: false },
    { elapsed: 24 * 60 * 60 * 1000, required: false },
    { elapsed: 24 * 60 * 60 * 1000 + 1, required: true },
    { elapsed: 30 * 60 * 60 * 1000, required: true },
  ])(
    'checks open shift approval after $elapsed milliseconds',
    async ({ elapsed, required }) => {
      const before = Date.parse('2026-12-10T12:00:00Z');
      const now = before + elapsed;

      vi.spyOn(Date, 'now').mockReturnValue(now);
      vi.resetModules();

      const dbModule = await import('../../src/main/database/db');

      const shifts =
        await import('../../src/main/database/repositories/cash-shifts.repo');

      const clock = await import('../../src/main/database/system-clock-guard');

      dbModule.resetDatabaseData();

      const shift = shifts.openCashShift({
        opened_by: 1,
        opening_counted_amount: 0,
      });

      const db = dbModule.getDb();

      try {
        db.prepare(
          `
          UPDATE cash_shifts
          SET
            opened_at = '2026-12-10 12:00:00',
            business_date = '2026-12-10'
          WHERE id = ?
        `,
        ).run(shift.id);

        db.prepare(
          `
          INSERT INTO app_settings (key, value)
          VALUES (
            'system_clock_last_seen_epoch_ms',
            ?
          )
          ON CONFLICT(key)
          DO UPDATE SET value = excluded.value
        `,
        ).run(String(before));

        delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

        expect(Boolean(clock.getOpenShiftClockApproval())).toBe(required);

        if (required) {
          expect(() => clock.assertSystemClockStable()).toThrow();
        } else {
          expect(() => clock.assertSystemClockStable()).not.toThrow();
        }

        expect(shifts.getCashShiftById(shift.id)).toMatchObject({
          status: 'open',
          business_date: '2026-12-10',
        });
      } finally {
        dbModule.closeDb();
      }
    },
    30000,
  );

  it('detects clock rollback across application restart', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const firstTime = Date.parse('2026-10-07T12:00:00.000Z');

    vi.spyOn(Date, 'now').mockReturnValue(firstTime);

    vi.resetModules();

    let dbModule = await import('../../src/main/database/db');

    let clockGuard = await import('../../src/main/database/system-clock-guard');

    const db = dbModule.getDb();

    db.prepare(
      `
          DELETE FROM app_settings

          WHERE key =
            'system_clock_last_seen_epoch_ms'
          `,
    ).run();

    clockGuard.confirmSystemClockReference();

    const savedReference = db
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

    expect(Number(savedReference?.value)).toBe(firstTime);

    dbModule.closeDb();

    /*
     * نحاكي إغلاق البرنامج،
     * رجوع ساعة Windows للخلف
     * 10 دقائق، ثم تشغيله من جديد.
     */
    vi.restoreAllMocks();

    vi.spyOn(Date, 'now').mockReturnValue(firstTime - 10 * 60 * 1000);

    vi.resetModules();

    dbModule = await import('../../src/main/database/db');

    clockGuard = await import('../../src/main/database/system-clock-guard');

    dbModule.getDb();

    expect(() => clockGuard.assertSystemClockStable()).toThrow(
      'ساعة الجهاز أقدم من آخر وقت مسجل في النظام',
    );
  });

  it('blocks creating another shift after a one-month runtime clock jump', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const firstTime = Date.parse('2026-10-07T12:00:00.000Z');

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(firstTime);

    vi.resetModules();

    const dbModule = await import('../../src/main/database/db');

    const cashShifts =
      await import('../../src/main/database/repositories/cash-shifts.repo');

    const db = dbModule.getDb();

    dbModule.resetDatabaseData();

    const firstShift = cashShifts.openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    cashShifts.closeCashShift({
      shift_id: firstShift.id,

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: 1,
    });

    const before = db
      .prepare(
        `
          SELECT
            COUNT(*) AS count

          FROM cash_shifts
          `,
      )
      .get() as {
      count: number;
    };

    /*
     * البرنامج ما زال مفتوحًا
     * ثم Windows اتقدم شهر.
     */
    dateNowSpy.mockReturnValue(firstTime + 31 * 24 * 60 * 60 * 1000);

    expect(() =>
      cashShifts.openCashShift({
        opening_counted_amount: 0,

        opened_by: 1,
      }),
    ).toThrow(
      'تم اكتشاف تغيير غير طبيعي في ساعة أو تاريخ الجهاز أثناء تشغيل البرنامج',
    );

    const after = db
      .prepare(
        `
          SELECT
            COUNT(*) AS count

          FROM cash_shifts
          `,
      )
      .get() as {
      count: number;
    };

    /*
     * أهم Assertion:
     * لم يتم إنشاء شفت جديد.
     */
    expect(after.count).toBe(before.count);
  });

  it.each([
    {
      label: 'future',
      offsetMs: 31 * 24 * 60 * 60 * 1000,
    },

    {
      label: 'past',
      offsetMs: -31 * 24 * 60 * 60 * 1000,
    },
  ])(
    'blocks opening a shift immediately after a $label runtime clock jump',
    async ({ offsetMs }) => {
      delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

      const firstTime = Date.parse('2026-10-08T01:00:00.000Z');

      const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(firstTime);

      vi.resetModules();

      const dbModule = await import('../../src/main/database/db');

      const cashShifts =
        await import('../../src/main/database/repositories/cash-shifts.repo');

      const db = dbModule.getDb();

      dbModule.resetDatabaseData();

      const firstShift = cashShifts.openCashShift({
        opening_counted_amount: 0,

        opened_by: 1,
      });

      cashShifts.closeCashShift({
        shift_id: firstShift.id,

        closing_counted_amount: 0,

        left_for_next_shift: 0,

        closed_by: 1,
      });

      const before = db
        .prepare(
          `
        SELECT
          COUNT(*) AS count

        FROM cash_shifts
        `,
        )
        .get() as {
        count: number;
      };

      dateNowSpy.mockReturnValue(firstTime + offsetMs);

      /*
       * مجرد فتح Popup نفسه
       * لازم يتمنع.
       */
      expect(() => cashShifts.getCashShiftOpeningPreview()).toThrow(
        'تم اكتشاف تغيير غير طبيعي في ساعة أو تاريخ الجهاز أثناء تشغيل البرنامج',
      );

      /*
       * وحتى لو حاول تجاوز
       * الـPreview وفتح مباشرة.
       */
      expect(() =>
        cashShifts.openCashShift({
          opening_counted_amount: 0,

          opened_by: 1,
        }),
      ).toThrow(
        'تم اكتشاف تغيير غير طبيعي في ساعة أو تاريخ الجهاز أثناء تشغيل البرنامج',
      );

      const after = db
        .prepare(
          `
        SELECT
          COUNT(*) AS count

        FROM cash_shifts
        `,
        )
        .get() as {
        count: number;
      };

      expect(after.count).toBe(before.count);
    },
  );

  it('ignores a benign Windows time-change notification when the clock did not materially move', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const firstTime = Date.parse('2026-10-08T12:00:00.000Z');

    vi.spyOn(Date, 'now').mockReturnValue(firstTime);

    vi.resetModules();

    const dbModule = await import('../../src/main/database/db');

    const clockGuard =
      await import('../../src/main/database/system-clock-guard');

    const cashShifts =
      await import('../../src/main/database/repositories/cash-shifts.repo');

    dbModule.getDb();

    dbModule.resetDatabaseData();

    const firstShift = cashShifts.openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    cashShifts.closeCashShift({
      shift_id: firstShift.id,

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: 1,
    });

    /*
     * Date.now في الاختبار ثابت على firstTime،
     * بينما SQLite CURRENT_TIMESTAMP لا يتأثر
     * بالـJavaScript mock.
     *
     * نخلي closed_at مطابقًا لنفس الساعة
     * التي يحاكيها الاختبار.
     */
    const mockedClosedAt = new Date(firstTime)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

    dbModule
      .getDb()
      .prepare(
        `
        UPDATE cash_shifts
        SET closed_at = ?
        WHERE id = ?
        `,
      )
      .run(mockedClosedAt, firstShift.id);

    /*
     * نحاكي WM_TIMECHANGE من Windows
     * بدون تغيير فعلي مهم في الساعة.
     *
     * مثال:
     * Time Sync أو تغيير Time Zone.
     */
    clockGuard.markSystemClockChangedByWindows();

    expect(() => cashShifts.getCashShiftOpeningPreview()).not.toThrow();

    const secondShift = cashShifts.openCashShift({
      opening_counted_amount: 0,

      opened_by: 1,
    });

    expect(secondShift.status).toBe('open');

    expect(secondShift.id).toBeGreaterThan(firstShift.id);
  });

  it.each(['2026-04-23T21:59:59Z', '2026-10-29T20:59:59Z'])(
    'does not lock the runtime clock during a natural DST transition at %s',
    async (transitionStart) => {
      delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

      const before = Date.parse(transitionStart);

      const now = vi.spyOn(Date, 'now').mockReturnValue(before);

      vi.resetModules();

      const clockGuard =
        await import('../../src/main/database/system-clock-guard');

      expect(() => clockGuard.assertRuntimeSystemClockStable()).not.toThrow();

      now.mockReturnValue(before + 1000);

      clockGuard.markSystemClockChangedByWindows();

      expect(() => clockGuard.assertRuntimeSystemClockStable()).not.toThrow();
    },
  );

  it('does not hide a real clock jump behind an unexpected resume event', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const before = Date.parse('2026-12-10T12:00:00Z');

    const now = vi.spyOn(Date, 'now').mockReturnValue(before);

    vi.resetModules();

    const clockGuard =
      await import('../../src/main/database/system-clock-guard');

    now.mockReturnValue(before + 3_600_000);

    clockGuard.handleSystemResume();

    expect(() => clockGuard.assertRuntimeSystemClockStable()).toThrow();
  });

  it('keeps an open shift unchanged and blocks closing it after a real Windows clock jump', async () => {
    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    const firstTime = Date.parse('2026-10-08T12:00:00.000Z');

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(firstTime);

    vi.resetModules();

    const dbModule = await import('../../src/main/database/db');

    const clockGuard =
      await import('../../src/main/database/system-clock-guard');

    const cashShifts =
      await import('../../src/main/database/repositories/cash-shifts.repo');

    const db = dbModule.getDb();

    dbModule.resetDatabaseData();

    const shift = cashShifts.openCashShift({
      opening_counted_amount: 100,

      opened_by: 1,
    });

    const originalBusinessDate = shift.business_date;

    /*
     * تغيير حقيقي وخطر:
     * Windows اتقدم 10 دقائق
     * بينما البرنامج ما زال مفتوحًا.
     */
    dateNowSpy.mockReturnValue(firstTime + 10 * 60 * 1000);

    clockGuard.markSystemClockChangedByWindows();

    expect(() => cashShifts.getCashShiftExpectedBalance(shift.id)).toThrow(
      'تم اكتشاف تغيير في تاريخ أو وقت الجهاز أثناء تشغيل البرنامج',
    );

    expect(() =>
      cashShifts.closeCashShift({
        shift_id: shift.id,

        closing_counted_amount: 100,

        left_for_next_shift: 100,

        closed_by: 1,
      }),
    ).toThrow('تم اكتشاف تغيير في تاريخ أو وقت الجهاز أثناء تشغيل البرنامج');

    const storedShift = db
      .prepare(
        `
      SELECT
        status,
        business_date,
        closed_at

      FROM cash_shifts

      WHERE id = ?
      `,
      )
      .get(shift.id) as {
      status: string;

      business_date: string;

      closed_at: string | null;
    };

    expect(storedShift.status).toBe('open');

    expect(storedShift.business_date).toBe(originalBusinessDate);

    expect(storedShift.closed_at).toBeNull();
  });
});
