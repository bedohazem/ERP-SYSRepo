import { EventEmitter } from 'node:events';

import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  createUser,
  findUserByUsername,
  getEffectiveUserPermissions,
  setUserPermissions,
} from '../../src/main/database/repositories/user.repo';

import { createCashMovement } from '../../src/main/database/repositories/cash.repo';

import {
  closeCashShift,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';

import { startAuthSession } from '../../src/main/auth-session';

import { registerCashIpc } from '../../src/main/ipc/cash.ipc';

import { registerReportsIpc } from '../../src/main/ipc/reports.ipc';

type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => any;

const handlers = new Map<string, Handler>();

function makeClient() {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},

    isDestroyed: () => false,
  });

  const event = {
    sender,

    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;

  return {
    sender,
    event,
  };
}

async function invoke(
  event: IpcMainInvokeEvent,
  channel: string,
  ...args: any[]
) {
  const handler = handlers.get(channel);

  if (!handler) {
    throw new Error(`Missing handler: ${channel}`);
  }

  return handler(event, ...args);
}

import { resetSystemClockRuntimeAnchor } from '../../src/main/database/system-clock-guard';

import {
  getSessionSettings,
  saveSessionSettings,
} from '../../src/main/database/repositories/session-settings.repo';

describe('financial IPC session scope', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });

    registerCashIpc();
    registerReportsIpc();
  });

  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  afterAll(() => {
    vi.mocked(ipcMain.handle).mockReset();

    closeDb();
  });

  it('requires valid administrator credentials for open shift clock approval', async () => {
    const admin = findUserByUsername('admin')!;

    const cashier = createUser(
      'Clock Approval Cashier',
      'clock_approval_cashier',
      'Cashier5678',
      'cashier',
    );

    const shift = openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    const previous = Date.now() - 25 * 60 * 60 * 1000;
    const openedAt = new Date(previous).toISOString();

    const db = getDb();

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        opened_at = ?,
        business_date = erp_business_date(?)
      WHERE id = ?
    `,
    ).run(openedAt, openedAt, shift.id);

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
    ).run(String(previous));

    const anonymous = makeClient();
    const client = makeClient();

    startAuthSession(client.event, cashier.id);

    const oldBypass = process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    try {
      delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

      await expect(
        invoke(anonymous.event, 'cash-shifts:clock-approval-status'),
      ).rejects.toThrow();

      const pending = await invoke(
        client.event,
        'cash-shifts:clock-approval-status',
      );

      expect(pending.shift_id).toBe(shift.id);

      await expect(
        invoke(anonymous.event, 'cash-shifts:approve-clock', {
          ...pending,
          admin_username: 'admin',
          admin_password: 'Admin1234',
        }),
      ).rejects.toThrow();

      await expect(
        invoke(client.event, 'cash-shifts:approve-clock', {
          ...pending,
          admin_username: 'admin',
          admin_password: 'wrong-password',
        }),
      ).rejects.toThrow();

      await expect(
        invoke(client.event, 'cash-shifts:approve-clock', {
          ...pending,
          admin_username: 'clock_approval_cashier',
          admin_password: 'Cashier5678',
        }),
      ).rejects.toThrow();

      await expect(
        invoke(client.event, 'cash-shifts:clock-check'),
      ).rejects.toThrow();

      expect(
        await invoke(client.event, 'cash-shifts:approve-clock', {
          ...pending,
          admin_username: 'admin',
          admin_password: 'Admin1234',
        }),
      ).toEqual({ ok: true });

      expect(
        await invoke(client.event, 'cash-shifts:clock-approval-status'),
      ).toBeNull();

      expect(await invoke(client.event, 'cash-shifts:clock-check')).toEqual({
        ok: true,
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
        user_id: cashier.id,
        approved_by: admin.id,
        entity_id: shift.id,
      });

      expect(
        db
          .prepare(
            `
          SELECT status, business_date, opened_at
          FROM cash_shifts
          WHERE id = ?
        `,
          )
          .get(shift.id),
      ).toEqual({
        status: 'open',
        business_date: pending.business_date,
        opened_at: openedAt,
      });
    } finally {
      if (oldBypass === undefined) {
        delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;
      } else {
        process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS = oldBypass;
      }
    }
  }, 30000);

  it('does not extend idle sessions through passive clock polling', async () => {
    const admin = findUserByUsername('admin')!;
    const originalSettings = getSessionSettings();

    vi.useFakeTimers();

    try {
      saveSessionSettings({
        auto_lock_enabled: true,
        idle_minutes: 5,
      });

      const { event } = makeClient();

      startAuthSession(event, admin.id);

      vi.advanceTimersByTime(2 * 60 * 1000);

      expect(
        await invoke(event, 'cash-shifts:clock-approval-status'),
      ).toBeNull();

      vi.advanceTimersByTime(2 * 60 * 1000);

      expect(
        await invoke(event, 'cash-shifts:clock-approval-status'),
      ).toBeNull();

      vi.advanceTimersByTime(61 * 1000);

      await expect(
        invoke(event, 'cash-shifts:clock-approval-status'),
      ).rejects.toThrow('عدم الاستخدام');
    } finally {
      vi.useRealTimers();

      saveSessionSettings(originalSettings);

      resetSystemClockRuntimeAnchor();
    }
  });

  it('requires real administrator credentials for open shift clock approval', async () => {
    const db = getDb();

    const admin = findUserByUsername('admin')!;

    const cashier = createUser(
      'Clock Approval Cashier',
      'clock_approval_cashier',
      'Cashier5678',
      'cashier',
    );

    const shift = openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    const before = Date.now() - 25 * 60 * 60 * 1000;

    db.prepare(
      `
      UPDATE cash_shifts
      SET
        opened_at = ?,
        business_date = erp_business_date(?)
      WHERE id = ?
    `,
    ).run(
      new Date(before).toISOString(),
      new Date(before).toISOString(),
      shift.id,
    );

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

    const anonymous = makeClient();

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    resetSystemClockRuntimeAnchor();

    delete process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS;

    try {
      await expect(
        invoke(anonymous.event, 'cash-shifts:clock-approval-status'),
      ).rejects.toThrow('سجل الدخول أولًا');

      const pending = await invoke(
        cashierClient.event,
        'cash-shifts:clock-approval-status',
      );

      expect(pending).toMatchObject({
        shift_id: shift.id,
        previous_reference_ms: before,
      });

      const payload = {
        shift_id: pending.shift_id,
        previous_reference_ms: pending.previous_reference_ms,
        current_epoch_ms: pending.current_epoch_ms,
        admin_username: admin.username,
        admin_password: 'Admin1234',
      };

      await expect(
        invoke(anonymous.event, 'cash-shifts:approve-clock', payload),
      ).rejects.toThrow('سجل الدخول أولًا');

      await expect(
        invoke(cashierClient.event, 'cash-shifts:approve-clock', {
          ...payload,
          admin_password: 'WrongPassword',
        }),
      ).rejects.toThrow('بيانات اعتماد المدير غير صحيحة');

      await expect(
        invoke(cashierClient.event, 'cash-shifts:approve-clock', {
          ...payload,
          admin_username: cashier.username,
          admin_password: 'Cashier5678',
        }),
      ).rejects.toThrow('بيانات اعتماد المدير غير صحيحة');

      await expect(
        invoke(cashierClient.event, 'cash-shifts:clock-check'),
      ).rejects.toThrow('يلزم اعتماد المدير');

      db.exec(`
        CREATE TEMP TRIGGER reject_clock_approval_audit
        BEFORE INSERT ON activity_logs
        WHEN NEW.action = 'cash_shift_clock_approved'
        BEGIN
          SELECT RAISE(ABORT, 'Audit failed');
        END;
      `);

      try {
        await expect(
          invoke(cashierClient.event, 'cash-shifts:approve-clock', payload),
        ).rejects.toThrow('تعذر تسجيل سجل المراجعة');

        expect(
          await invoke(
            cashierClient.event,
            'cash-shifts:clock-approval-status',
          ),
        ).toMatchObject({
          previous_reference_ms: before,
        });
      } finally {
        db.exec('DROP TRIGGER IF EXISTS reject_clock_approval_audit');
      }

      expect(
        await invoke(cashierClient.event, 'cash-shifts:approve-clock', payload),
      ).toEqual({ ok: true });

      expect(
        await invoke(cashierClient.event, 'cash-shifts:clock-approval-status'),
      ).toBeNull();

      expect(
        await invoke(cashierClient.event, 'cash-shifts:clock-check'),
      ).toEqual({ ok: true });

      expect(
        db
          .prepare(
            `
          SELECT user_id, approved_by, entity_id
          FROM activity_logs
          WHERE action = 'cash_shift_clock_approved'
        `,
          )
          .all(),
      ).toEqual([
        {
          user_id: cashier.id,
          approved_by: admin.id,
          entity_id: shift.id,
        },
      ]);

      expect(
        db
          .prepare(
            `
          SELECT status, business_date
          FROM cash_shifts
          WHERE id = ?
        `,
          )
          .get(shift.id),
      ).toEqual({
        status: 'open',
        business_date: pending.business_date,
      });

      await expect(
        invoke(cashierClient.event, 'cash-shifts:approve-clock', payload),
      ).rejects.toThrow('لا يوجد اعتماد توقيت مطلوب');
    } finally {
      process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS = '1';

      resetSystemClockRuntimeAnchor();
    }
  }, 30000);

  it('requires authentication for cash and reports summaries', async () => {
    const { event } = makeClient();

    await expect(invoke(event, 'cash:summary', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'reports:summary', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );
  });

  it('forces cashiers to their own cash summary', async () => {
    const admin = findUserByUsername('admin')!;

    const cashier = createUser(
      'Scoped Cashier',
      'scoped_cashier',
      'Cashier5678',
      'cashier',
    );

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 100,
      payment_method: 'owner_bank',
      created_by: admin.id,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 40,
      payment_method: 'owner_bank',
      created_by: cashier.id,
    });

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const result = await invoke(event, 'cash:summary', {
      /*
       * محاولة تزوير ID المدير.
       * الـIPC لازم يتجاهله.
       */
      created_by: admin.id,

      payment_method: 'owner_bank',
    });

    expect(Number(result.total_in)).toBe(40);

    expect(Number(result.balance)).toBe(40);
  });

  it('gives cashiers only their active shift dashboard and blocks full reports', async () => {
    const db = getDb();

    const admin = findUserByUsername('admin')!;

    const cashier = createUser(
      'Report Cashier',

      'report_cashier',

      'Cashier5678',

      'cashier',
    );

    /*
     * شفت قديم للمدير.
     */
    const adminShift = openCashShift({
      opening_counted_amount: 0,

      opened_by: admin.id,
    });

    const insertSale = db.prepare(
      `
        INSERT INTO sales (
          type,
          user_id,
          business_date,
          shift_id,
          sub_total,
          discount_value,
          grand_total,
          paid,
          change_amount,
          payment_method
        )

        VALUES (
          'sale',
          ?,
          date(
            'now',
            'localtime'
          ),
          ?,
          ?,
          0,
          ?,
          ?,
          0,
          'cash'
        )
        `,
    );

    insertSale.run(admin.id, adminShift.id, 100, 100, 100);

    closeCashShift({
      shift_id: adminShift.id,

      closing_counted_amount: 0,

      left_for_next_shift: 0,

      closed_by: admin.id,
    });

    /*
     * يبدأ شفت الكاشير الجديد.
     */
    const cashierShift = openCashShift({
      opening_counted_amount: 0,

      opened_by: cashier.id,
    });

    insertSale.run(cashier.id, cashierShift.id, 40, 40, 40);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    await expect(invoke(event, 'reports:summary', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    /*
     * محاولة إرسال ID المدير
     * لا تغير الشفت الذي يراه
     * الكاشير.
     */
    const result = await invoke(event, 'reports:cashier-dashboard', {
      user_id: admin.id,

      shift_id: adminShift.id,
    });

    expect(result.shift?.id).toBe(cashierShift.id);

    expect(result.sales.invoices_count).toBe(1);

    expect(result.sales.invoice_sales).toBe(40);

    expect('cashAccounts' in result).toBe(false);

    expect('cashAccountsTotalBalance' in result).toBe(false);
  });

  it('blocks cashiers from cash management without permission', async () => {
    const cashier = createUser(
      'Blocked Cashier',
      'blocked_cashier',
      'Cashier5678',
      'cashier',
    );

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    await expect(invoke(event, 'cash:list', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(
      invoke(event, 'cash:create-movement', {
        type: 'deposit',

        amount: 100,

        payment_method: 'store_cash',
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(
      invoke(event, 'cash:transfer', {
        from_account: 'owner_cash',

        to_account: 'owner_bank',

        amount: 50,
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');
  });

  it('blocks cashiers from shift management details without permission', async () => {
    const cashier = createUser(
      'Blind Cashier',
      'blind_cashier',
      'Cashier5678',
      'cashier',
    );

    const shift = openCashShift({
      opening_counted_amount: 100,

      opened_by: cashier.id,
    });

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    await expect(
      invoke(
        cashierClient.event,

        'cash-shifts:preview',

        shift.id,
      ),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(
      invoke(
        cashierClient.event,

        'cash-shifts:day-summary',

        {
          business_date: '2026-09-16',
        },
      ),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');
  });

  it('redacts reconciliation targets from cashier shift responses', async () => {
    const admin = findUserByUsername('admin')!;

    const previousShift = openCashShift({
      opening_counted_amount: 100,

      opened_by: admin.id,
    });

    closeCashShift({
      shift_id: previousShift.id,

      closing_counted_amount: 100,

      left_for_next_shift: 80,

      closed_by: admin.id,
    });

    const cashier = createUser(
      'Blind Reconciliation Cashier',
      'blind_reconciliation_cashier',
      'Cashier5678',
      'cashier',
    );

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    const preview = await invoke(
      cashierClient.event,
      'cash-shifts:opening-preview',
    );

    expect(preview.has_previous_shift).toBe(true);

    expect(preview.expected_opening_amount).toBeNull();

    expect(preview.previous_shift_id).toBeNull();

    const opened = await invoke(cashierClient.event, 'cash-shifts:open', {
      opening_counted_amount: 70,
    });

    expect('expected_opening_amount' in opened).toBe(false);

    expect('opening_difference' in opened).toBe(false);

    const current = await invoke(cashierClient.event, 'cash-shifts:get-open');

    expect(current.id).toBe(opened.id);

    expect(current.business_date).toBe(preview.suggested_business_date);

    expect('opening_difference' in current).toBe(false);

    const closed = await invoke(cashierClient.event, 'cash-shifts:close', {
      shift_id: opened.id,

      closing_counted_amount: 60,

      left_for_next_shift: 50,
    });

    expect(closed.status).toBe('closed');
    expect(closed.closed_at).toBeTruthy();

    expect('expected_closing_amount' in closed).toBe(false);

    expect('closing_difference' in closed).toBe(false);
  });

  it('keeps reconciliation details available to admins', async () => {
    const admin = findUserByUsername('admin')!;

    const shift = openCashShift({
      opening_counted_amount: 250,

      opened_by: admin.id,
    });

    const adminClient = makeClient();

    startAuthSession(adminClient.event, admin.id);

    const preview = await invoke(
      adminClient.event,
      'cash-shifts:preview',
      shift.id,
    );

    expect(preview.shift_id).toBe(shift.id);

    expect(preview.expected_closing_amount).toBe(250);
  });

  it('keeps store_safe hidden from non-admin users even with cash management permission', async () => {
    const admin = findUserByUsername('admin')!;

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 500,
      payment_method: 'store_safe',
      created_by: admin.id,
    });

    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 100,
      payment_method: 'owner_cash',
      created_by: admin.id,
    });

    const cashier = createUser(
      'Cash Manager',
      'cash_manager',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'cash.manage',
    ]);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const movements = await invoke(event, 'cash:list', {});

    expect(
      movements.rows.some((row: any) => row.payment_method === 'store_safe'),
    ).toBe(false);

    expect(
      movements.rows.some((row: any) => row.payment_method === 'owner_cash'),
    ).toBe(true);

    const summary = await invoke(event, 'cash:summary', {});

    expect(Number(summary.balance)).toBe(100);

    const safeSummary = await invoke(event, 'cash:summary', {
      payment_method: 'store_safe',
    });

    expect(Number(safeSummary.balance)).toBe(0);

    await expect(
      invoke(event, 'cash:create-movement', {
        type: 'deposit',

        amount: 50,

        payment_method: 'store_safe',
      }),
    ).rejects.toThrow('الخزنة الآمنة متاحة لمدير النظام فقط');
  });

  it('lets shift managers load safe user options without granting user administration data', async () => {
    const cashier = createUser(
      'Shift Manager',
      'shift_manager',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'shifts.manage',
    ]);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const users = await invoke(event, 'cash-shifts:users');

    expect(Array.isArray(users)).toBe(true);

    expect(users.length).toBeGreaterThan(0);

    for (const user of users) {
      expect(Object.keys(user).sort()).toEqual(['id', 'name', 'role']);
    }
  });

  it('rejects malformed cash and shift inputs before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    /*
     * Number(true) = 1.
     * الـIPC يجب ألا يسمح
     * بتحويل Boolean إلى مبلغ.
     */
    await expect(
      invoke(event, 'cash:create-movement', {
        type: 'deposit',

        amount: true,

        payment_method: 'owner_cash',
      }),
    ).rejects.toThrow('مبلغ حركة الخزنة غير صحيح');

    /*
     * resolveCashAccount القديم
     * كان يحول أي قيمة مجهولة
     * إلى store_cash.
     */
    await expect(
      invoke(event, 'cash:transfer', {
        from_account: 'not_a_real_account',

        to_account: 'owner_bank',

        amount: 10,
      }),
    ).rejects.toThrow('حساب التحويل المصدر غير صحيح');

    /*
     * Number(true) = 1 كذلك،
     * فلا نقبل Boolean كجرد افتتاح.
     */
    await expect(
      invoke(event, 'cash-shifts:open', {
        opening_counted_amount: true,
      }),
    ).rejects.toThrow('رصيد افتتاح الشفت غير صحيح');
  });
});
