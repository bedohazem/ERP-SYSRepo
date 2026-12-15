import { beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import {
  closeCashShift,
  getCashShiftExpectedBalance,
  getOpenCashShift,
  getAttributableOpenCashShift,
  openCashShift,
  getCashShiftOpeningPreview,
  requireOperationalCashShift,
  resolveFinancialOperationShift,
  getCashShiftDaySummary,
  listCashShiftVariances,
  getCashShiftDetails,
  listCashShifts,
  resolveCashShiftVariance,
  forceCloseCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';
import { getLocalBusinessDate } from '../../src/main/database/system-clock-guard';
import {
  createCashMovement,
  getCashSummary,
} from '../../src/main/database/repositories/cash.repo';

describe('cash shifts repository', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  it('opens first shift and reconciles drawer balance to actual counted amount', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    expect(shift.status).toBe('open');

    expect(shift.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect(shift.expected_opening_amount).toBeNull();

    expect(shift.opening_counted_amount).toBe(500);

    expect(shift.opening_difference).toBe(0);

    expect(getOpenCashShift()?.id).toBe(shift.id);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(500);
  });

  it('shows previous handover before opening the next shift', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 300,
      closed_by: 1,
    });

    const preview = getCashShiftOpeningPreview();

    expect(preview.can_open).toBe(true);

    expect(preview.previous_shift_id).toBe(firstShift.id);

    expect(preview.expected_opening_amount).toBe(300);
  });

  it('uses the previous shift closing day for continuity when a shift spans multiple days', () => {
    const db = getDb();

    const currentBusinessDate = getLocalBusinessDate();

    const previousDate = new Date(`${currentBusinessDate}T00:00:00Z`);

    previousDate.setUTCDate(previousDate.getUTCDate() - 3);

    const oldBusinessDate = previousDate.toISOString().slice(0, 10);

    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 500,
      closed_by: 1,
    });

    /*
     * نحاكي شفت بدأ من 3 أيام
     * لكنه استمر مفتوحًا حتى اليوم.
     */
    db.prepare(
      `
    UPDATE cash_shifts
    SET
      business_date = ?,
      closed_at = CURRENT_TIMESTAMP
    WHERE id = ?
    `,
    ).run(oldBusinessDate, firstShift.id);

    const preview = getCashShiftOpeningPreview();

    expect(preview.previous_business_date).toBe(oldBusinessDate);

    expect(preview.previous_continuity_date).toBe(currentBusinessDate);

    expect(preview.business_date_gap_days).toBe(0);

    expect(preview.requires_date_confirmation).toBe(false);

    expect(preview.clock_moved_backward).toBe(false);

    const secondShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    expect(secondShift.business_date).toBe(currentBusinessDate);
  });

  it('still requires confirmation when the store was actually closed for multiple days', () => {
    const db = getDb();

    const currentBusinessDate = getLocalBusinessDate();

    const previousDate = new Date(`${currentBusinessDate}T00:00:00Z`);

    previousDate.setUTCDate(previousDate.getUTCDate() - 3);

    const oldBusinessDate = previousDate.toISOString().slice(0, 10);

    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 500,
      closed_by: 1,
    });

    /*
     * هنا نحاكي أن الشفت نفسه
     * انتهى فعلًا من 3 أيام.
     */
    db.prepare(
      `
    UPDATE cash_shifts
    SET
      business_date = ?,
      closed_at = ?
    WHERE id = ?
    `,
    ).run(oldBusinessDate, `${oldBusinessDate} 12:00:00`, firstShift.id);

    const preview = getCashShiftOpeningPreview();

    expect(preview.previous_continuity_date).toBe(oldBusinessDate);

    expect(preview.business_date_gap_days).toBe(3);

    expect(preview.requires_date_confirmation).toBe(true);

    expect(() =>
      openCashShift({
        opening_counted_amount: 500,
        opened_by: 1,
      }),
    ).toThrow('يلزم تأكيد المدير');
  });

  it('prevents opening more than one shift at the same time', () => {
    openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    expect(() =>
      openCashShift({
        opening_counted_amount: 600,
        opened_by: 1,
      }),
    ).toThrow('يوجد شفت مفتوح بالفعل');
  });

  it('prevents a cashier from operating on another cashier shift', () => {
    const db = getDb();

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, 'cashier', 1)
    `,
    ).run('Shift Cashier One', 'shift_cashier_one', 'x');

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, 'cashier', 1)
    `,
    ).run('Shift Cashier Two', 'shift_cashier_two', 'x');

    const firstCashier = db
      .prepare(
        `
      SELECT id
      FROM users
      WHERE username =
        'shift_cashier_one'
    `,
      )
      .get() as {
      id: number;
    };

    const secondCashier = db
      .prepare(
        `
      SELECT id
      FROM users
      WHERE username =
        'shift_cashier_two'
    `,
      )
      .get() as {
      id: number;
    };

    const shift = openCashShift({
      opening_counted_amount: 100,
      opened_by: firstCashier.id,
    });

    expect(requireOperationalCashShift(firstCashier.id).id).toBe(shift.id);

    expect(() => requireOperationalCashShift(secondCashier.id)).toThrow(
      'الشفت المفتوح تابع لمستخدم آخر',
    );

    /*
     * المستخدم رقم 1 هو الأدمن الافتراضي.
     */
    expect(requireOperationalCashShift(1).id).toBe(shift.id);
  });

  it('allows admin non-drawer financial operations without an open shift', () => {
    expect(resolveFinancialOperationShift(1, ['owner_bank'])).toBeNull();

    expect(resolveFinancialOperationShift(1, ['owner_cash'])).toBeNull();

    expect(resolveFinancialOperationShift(1, ['owner_vodafone'])).toBeNull();

    expect(() =>
      resolveFinancialOperationShift(
        1,
        ['store_cash'],
        'لا يمكن تنفيذ العملية بدون شفت مفتوح',
      ),
    ).toThrow('لا يمكن تنفيذ العملية بدون شفت مفتوح');
  });

  it('requires cashiers to have their own shift for every financial account', () => {
    const db = getDb();

    db.prepare(
      `
      INSERT INTO users (
        name,
        username,
        password,
        role,
        is_active
      )
      VALUES (?, ?, ?, 'cashier', 1)
      `,
    ).run('Financial Shift Cashier', 'financial_shift_cashier', 'x');

    const cashier = db
      .prepare(
        `
        SELECT id
        FROM users
        WHERE username = 'financial_shift_cashier'
        `,
      )
      .get() as {
      id: number;
    };

    expect(() =>
      resolveFinancialOperationShift(
        cashier.id,
        ['owner_bank'],
        'لا يمكن تنفيذ العملية بدون شفت مفتوح',
      ),
    ).toThrow('لا يمكن تنفيذ العملية بدون شفت مفتوح');

    const shift = openCashShift({
      opening_counted_amount: 100,
      opened_by: cashier.id,
    });

    expect(resolveFinancialOperationShift(cashier.id, ['owner_bank'])?.id).toBe(
      shift.id,
    );

    expect(resolveFinancialOperationShift(cashier.id, ['store_cash'])?.id).toBe(
      shift.id,
    );
  });

  it('calculates expected drawer balance from shift cash movements', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    createCashMovement({
      type: 'expense',
      direction: 'out',
      amount: 100,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    const preview = getCashShiftExpectedBalance(shift.id);

    expect(preview.opening_counted_amount).toBe(500);

    expect(preview.cash_in).toBe(1000);
    expect(preview.cash_out).toBe(100);

    expect(preview.expected_closing_amount).toBe(1400);
  });

  it('closes matching shift and transfers excess to safe', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    const closed = closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 1500,

      left_for_next_shift: 300,

      closed_by: 1,
    });

    expect(closed.status).toBe('closed');

    expect(closed.expected_closing_amount).toBe(1500);

    expect(closed.closing_counted_amount).toBe(1500);

    expect(closed.closing_difference).toBe(0);

    expect(closed.left_for_next_shift).toBe(300);

    expect(closed.safe_transfer_amount).toBe(1200);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(300);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1200);

    const variance = getDb()
      .prepare(
        `
        SELECT id

        FROM cash_shift_variances

        WHERE shift_id = ?
          AND stage = 'closing'

        LIMIT 1
        `,
      )
      .get(shift.id);

    expect(variance).toBeUndefined();
  });

  it('force closes an abandoned shift without creating a fake physical count', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,

      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',

      direction: 'in',

      amount: 1000,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: shift.id,
    });

    const closed = forceCloseCashShift({
      shift_id: shift.id,

      closed_by: 1,

      approved_by: 1,

      reason: 'الكاشير غير متاح ولا يمكن تنفيذ جرد فعلي',
    });

    expect(closed.status).toBe('closed');

    expect(closed.expected_closing_amount).toBe(1500);

    expect(closed.closing_counted_amount).toBeNull();

    expect(closed.closing_difference).toBeNull();

    expect(closed.left_for_next_shift).toBe(1500);

    expect(Number(closed.safe_transfer_amount || 0)).toBe(0);

    /*
     * لا يتم تحريك الأموال
     * أثناء Force Close.
     */
    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(1500);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(0);

    const closingVariance = getDb()
      .prepare(
        `
        SELECT id

        FROM cash_shift_variances

        WHERE
          shift_id = ?

          AND stage =
            'closing'
        `,
      )
      .get(shift.id);

    expect(closingVariance).toBeUndefined();

    const preview = getCashShiftOpeningPreview();

    expect(preview.expected_opening_amount).toBe(1500);

    /*
     * أول عد فعلي بعد الطوارئ
     * هو اللي يكشف الفرق.
     */
    const nextShift = openCashShift({
      opening_counted_amount: 1400,

      opened_by: 1,
    });

    expect(nextShift.opening_difference).toBe(-100);

    const openingVariance = getDb()
      .prepare(
        `
        SELECT
          kind,
          amount,
          status

        FROM cash_shift_variances

        WHERE
          shift_id = ?

          AND stage =
            'opening'
        `,
      )
      .get(nextShift.id) as any;

    expect(openingVariance.kind).toBe('shortage');

    expect(Number(openingVariance.amount)).toBe(100);

    expect(openingVariance.status).toBe('pending');
  });

  it('records closing shortage without corrupting drawer balance', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    const closed = closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 1400,

      left_for_next_shift: 400,

      closed_by: 1,
    });

    expect(closed.expected_closing_amount).toBe(1500);

    expect(closed.closing_difference).toBe(-100);

    expect(closed.safe_transfer_amount).toBe(1000);

    const variance = getDb()
      .prepare(
        `
        SELECT *

        FROM cash_shift_variances

        WHERE shift_id = ?
          AND stage = 'closing'

        LIMIT 1
        `,
      )
      .get(shift.id) as any;

    expect(variance.kind).toBe('shortage');

    expect(Number(variance.amount)).toBe(100);

    expect(variance.status).toBe('pending');

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(400);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1000);
  });

  it('resolves a pending shift variance without changing cash balances', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 1400,

      left_for_next_shift: 400,

      closed_by: 1,
    });

    const pendingBefore = listCashShiftVariances({
      status: 'pending',
    });

    expect(pendingBefore.total).toBe(1);

    const variance = pendingBefore.rows[0];

    expect(variance.shift_id).toBe(shift.id);

    expect(variance.stage).toBe('closing');

    expect(variance.kind).toBe('shortage');

    expect(Number(variance.amount)).toBe(100);

    const drawerBefore = getCashSummary({
      payment_method: 'store_cash',
    }).balance;

    const safeBefore = getCashSummary({
      payment_method: 'store_safe',
    }).balance;

    const resolved = resolveCashShiftVariance({
      variance_id: variance.id,

      resolution_type: 'explained',

      resolution_notes: 'تمت مراجعة العجز واعتماد نتيجة الجرد',

      resolved_by: 1,
    });

    expect(resolved.status).toBe('resolved');

    expect(resolved.resolution_type).toBe('explained');

    expect(resolved.resolution_notes).toBe(
      'تمت مراجعة العجز واعتماد نتيجة الجرد',
    );

    expect(resolved.resolved_by).toBe(1);

    expect(resolved.resolved_at).toBeTruthy();

    expect(
      listCashShiftVariances({
        status: 'pending',
      }).total,
    ).toBe(0);

    expect(
      listCashShiftVariances({
        status: 'resolved',
      }).total,
    ).toBe(1);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(drawerBefore);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(safeBefore);

    expect(() =>
      resolveCashShiftVariance({
        variance_id: variance.id,

        resolution_type: 'approved',

        resolution_notes: 'محاولة مراجعة ثانية',

        resolved_by: 1,
      }),
    ).toThrow('تمت مراجعة فرق الشفت بالفعل');
  });

  it('allows only admins to resolve shift variances', () => {
    const db = getDb();

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )

    VALUES (
      ?,
      ?,
      ?,
      'cashier',
      1
    )
    `,
    ).run('Variance Cashier', 'variance_cashier', 'x');

    const cashier = db
      .prepare(
        `
      SELECT id

      FROM users

      WHERE username =
        'variance_cashier'
      `,
      )
      .get() as {
      id: number;
    };

    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 100,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 550,

      left_for_next_shift: 550,

      closed_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows[0];

    expect(() =>
      resolveCashShiftVariance({
        variance_id: variance.id,

        resolution_type: 'explained',

        resolution_notes: 'Trying as cashier',

        resolved_by: cashier.id,
      }),
    ).toThrow('مراجعة فروق الشفتات متاحة لمدير النظام فقط');
  });

  it('records closing surplus and keeps it pending', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    const closed = closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 1600,

      left_for_next_shift: 400,

      closed_by: 1,
    });

    expect(closed.closing_difference).toBe(100);

    const variance = getDb()
      .prepare(
        `
        SELECT *

        FROM cash_shift_variances

        WHERE shift_id = ?
          AND stage = 'closing'

        LIMIT 1
        `,
      )
      .get(shift.id) as any;

    expect(variance.kind).toBe('surplus');

    expect(Number(variance.amount)).toBe(100);

    expect(variance.status).toBe('pending');

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(400);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1200);
  });

  it('reverses rejected closing shortage into the selected non-drawer account', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 1400,
      left_for_next_shift: 400,
      closed_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows[0];

    expect(variance.kind).toBe('shortage');
    expect(Number(variance.amount)).toBe(100);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(400);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1000);

    const resolved = resolveCashShiftVariance({
      variance_id: variance.id,
      resolution_type: 'rejected',
      resolution_notes: 'العجز ناتج عن مصروف لم يتم تسجيله',
      reversal_account: 'store_safe',
      resolved_by: 1,
    });

    expect(resolved.status).toBe('resolved');
    expect(resolved.resolution_type).toBe('rejected');

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(400);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1100);

    const reversal = getDb()
      .prepare(
        `
      SELECT *
      FROM cash_movements
      WHERE reference_type = 'cash_shift_variance_reversal'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(variance.id) as any;

    expect(reversal).toBeTruthy();
    expect(reversal.direction).toBe('in');
    expect(Number(reversal.amount)).toBe(100);
    expect(reversal.payment_method).toBe('store_safe');
    expect(reversal.shift_id).toBeNull();
  });

  it('reverses rejected closing surplus from the selected non-drawer account', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 1600,
      left_for_next_shift: 400,
      closed_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows[0];

    expect(variance.kind).toBe('surplus');
    expect(Number(variance.amount)).toBe(100);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1200);

    const resolved = resolveCashShiftVariance({
      variance_id: variance.id,
      resolution_type: 'rejected',
      resolution_notes: 'الزيادة ناتجة عن عملية لم يتم تسجيلها',
      reversal_account: 'store_safe',
      resolved_by: 1,
    });

    expect(resolved.status).toBe('resolved');
    expect(resolved.resolution_type).toBe('rejected');

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(400);

    expect(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    ).toBe(1100);

    const reversal = getDb()
      .prepare(
        `
      SELECT *
      FROM cash_movements
      WHERE reference_type = 'cash_shift_variance_reversal'
        AND reference_id = ?
      LIMIT 1
      `,
      )
      .get(variance.id) as any;

    expect(reversal).toBeTruthy();
    expect(reversal.direction).toBe('out');
    expect(Number(reversal.amount)).toBe(100);
    expect(reversal.payment_method).toBe('store_safe');
    expect(reversal.shift_id).toBeNull();
  });

  it('does not allow rejected closing variance to be reversed against store drawer', () => {
    const shift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 1600,
      left_for_next_shift: 400,
      closed_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows[0];

    expect(() =>
      resolveCashShiftVariance({
        variance_id: variance.id,
        resolution_type: 'rejected',
        resolution_notes: 'محاولة عكس الفرق على درج المحل',
        reversal_account: 'store_cash',
        resolved_by: 1,
      }),
    ).toThrow('لا يمكن عكس فرق شفت مغلق على درج المحل');

    expect(
      listCashShiftVariances({
        status: 'pending',
      }).total,
    ).toBe(1);
  });

  it('compares next shift actual opening against previous handover', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 300,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: firstShift.id,
    });

    closeCashShift({
      shift_id: firstShift.id,

      closing_counted_amount: 800,

      left_for_next_shift: 800,

      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 750,
      opened_by: 1,
    });

    expect(secondShift.previous_shift_id).toBe(firstShift.id);

    expect(secondShift.expected_opening_amount).toBe(800);

    expect(secondShift.opening_counted_amount).toBe(750);

    expect(secondShift.opening_difference).toBe(-50);

    const variance = getDb()
      .prepare(
        `
        SELECT *

        FROM cash_shift_variances

        WHERE shift_id = ?
          AND stage = 'opening'

        LIMIT 1
        `,
      )
      .get(secondShift.id) as any;

    expect(variance.kind).toBe('shortage');

    expect(Number(variance.amount)).toBe(50);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(750);
  });

  it('corrects opening shortage to zero and resolves the variance', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 500,
      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 450,
      opened_by: 1,
    });

    expect(secondShift.expected_opening_amount).toBe(500);
    expect(secondShift.opening_counted_amount).toBe(450);
    expect(secondShift.opening_difference).toBe(-50);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(450);

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows.find(
      (row) => row.shift_id === secondShift.id && row.stage === 'opening',
    );

    expect(variance).toBeTruthy();
    expect(variance!.kind).toBe('shortage');
    expect(Number(variance!.amount)).toBe(50);

    const corrected = resolveCashShiftVariance({
      variance_id: variance!.id,
      resolution_type: 'corrected',
      resolution_notes: 'تم إعادة عد درج المحل',
      corrected_opening_amount: 500,
      resolved_by: 1,
    });

    expect(corrected.status).toBe('resolved');
    expect(corrected.resolution_type).toBe('corrected');
    expect(Number(corrected.amount)).toBe(0);

    const updatedShift = getOpenCashShift();

    expect(updatedShift?.id).toBe(secondShift.id);
    expect(updatedShift?.opening_counted_amount).toBe(500);
    expect(updatedShift?.opening_difference).toBe(0);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(500);

    const correctionMovement = getDb()
      .prepare(
        `
      SELECT *
      FROM cash_movements
      WHERE reference_type = 'cash_shift_opening_count_correction'
        AND reference_id = ?
      ORDER BY id DESC
      LIMIT 1
      `,
      )
      .get(variance!.id) as any;

    expect(correctionMovement).toBeTruthy();
    expect(correctionMovement.direction).toBe('in');
    expect(Number(correctionMovement.amount)).toBe(50);
    expect(correctionMovement.payment_method).toBe('store_cash');
    expect(correctionMovement.shift_id).toBe(secondShift.id);
  });

  it('keeps opening variance pending after a partial count correction', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 500,
      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 450,
      opened_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows.find(
      (row) => row.shift_id === secondShift.id && row.stage === 'opening',
    );

    expect(variance).toBeTruthy();
    expect(Number(variance!.amount)).toBe(50);

    const corrected = resolveCashShiftVariance({
      variance_id: variance!.id,
      resolution_type: 'corrected',
      resolution_notes: 'تم إعادة العد وظهر أن الجرد الصحيح 480',
      corrected_opening_amount: 480,
      resolved_by: 1,
    });

    expect(corrected.status).toBe('pending');
    expect(corrected.resolution_type).toBeNull();
    expect(corrected.kind).toBe('shortage');
    expect(Number(corrected.amount)).toBe(20);

    const updatedShift = getOpenCashShift();

    expect(updatedShift?.opening_counted_amount).toBe(480);
    expect(updatedShift?.opening_difference).toBe(-20);

    expect(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    ).toBe(480);
  });

  it('prevents correcting opening count after the shift is closed', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 500,
      left_for_next_shift: 500,
      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 450,
      opened_by: 1,
    });

    const variance = listCashShiftVariances({
      status: 'pending',
    }).rows.find(
      (row) => row.shift_id === secondShift.id && row.stage === 'opening',
    );

    expect(variance).toBeTruthy();

    closeCashShift({
      shift_id: secondShift.id,
      closing_counted_amount: 450,
      left_for_next_shift: 450,
      closed_by: 1,
    });

    expect(() =>
      resolveCashShiftVariance({
        variance_id: variance!.id,
        resolution_type: 'corrected',
        resolution_notes: 'محاولة تعديل شفت مغلق',
        corrected_opening_amount: 500,
        resolved_by: 1,
      }),
    ).toThrow('لا يمكن تصحيح جرد افتتاح شفت بعد إغلاقه، يمكن اعتماد الفرق فقط');

    const stillPending = listCashShiftVariances({
      status: 'pending',
    }).rows.find((row) => row.id === variance!.id);

    expect(stillPending).toBeTruthy();
    expect(Number(stillPending!.amount)).toBe(50);
  });

  it('allows only shift owner or admin to close shift', () => {
    const db = getDb();

    db.prepare(
      `
      INSERT INTO users (
        name,
        username,
        password,
        role,
        is_active
      )

      VALUES (?, ?, ?, 'cashier', 1)
      `,
    ).run('Cashier One', 'cashier_one', 'x');

    db.prepare(
      `
      INSERT INTO users (
        name,
        username,
        password,
        role,
        is_active
      )

      VALUES (?, ?, ?, 'cashier', 1)
      `,
    ).run('Cashier Two', 'cashier_two', 'x');

    const firstCashier = db
      .prepare(
        `
        SELECT id
        FROM users
        WHERE username = ?
        `,
      )
      .get('cashier_one') as {
      id: number;
    };

    const secondCashier = db
      .prepare(
        `
        SELECT id
        FROM users
        WHERE username = ?
        `,
      )
      .get('cashier_two') as {
      id: number;
    };

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: firstCashier.id,
    });

    expect(() =>
      closeCashShift({
        shift_id: shift.id,
        closing_counted_amount: 0,
        left_for_next_shift: 0,
        closed_by: secondCashier.id,
      }),
    ).toThrow('لا يمكن إغلاق الشفت إلا بواسطة صاحب الشفت أو المدير');

    expect(() =>
      closeCashShift({
        shift_id: shift.id,
        closing_counted_amount: 0,
        left_for_next_shift: 0,
        closed_by: 1,
      }),
    ).toThrow('سبب إغلاق المدير للشفت مطلوب');

    const closed = closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
      close_reason: 'إغلاق إداري للشفت',
    });

    expect(closed.status).toBe('closed');
  });

  it('moves legacy drawer excess to safe on the first shift without reducing total cash', () => {
    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 3267,
      payment_method: 'store_cash',
      created_by: 1,
    });

    const beforeDrawer = Number(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    );

    const beforeSafe = Number(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    );

    expect(beforeDrawer + beforeSafe).toBe(3267);

    const shift = openCashShift({
      opening_counted_amount: 10,
      opened_by: 1,
    });

    const drawer = Number(
      getCashSummary({
        payment_method: 'store_cash',
      }).balance,
    );

    const safe = Number(
      getCashSummary({
        payment_method: 'store_safe',
      }).balance,
    );

    expect(drawer).toBe(10);
    expect(safe).toBe(3257);

    expect(drawer + safe).toBe(3267);

    const preview = getCashShiftExpectedBalance(shift.id);

    expect(preview.expected_closing_amount).toBe(10);
  });

  it('rejects invalid shift amounts', () => {
    expect(() =>
      openCashShift({
        opening_counted_amount: Number.NaN,
        opened_by: 1,
      }),
    ).toThrow('رصيد افتتاح الشفت غير صحيح');

    const shift = openCashShift({
      opening_counted_amount: 100,
      opened_by: 1,
    });

    expect(() =>
      closeCashShift({
        shift_id: shift.id,
        closing_counted_amount: Number.NaN,
        left_for_next_shift: 0,
        closed_by: 1,
      }),
    ).toThrow('قيمة جرد إغلاق الشفت غير صحيحة');
  });

  it('summarizes drawer activity from shifts without counting safe handover transfers', () => {
    const db = getDb();

    const dayRow = db
      .prepare(
        `
      SELECT erp_business_date(CURRENT_TIMESTAMP) AS day
      `,
      )
      .get() as {
      day: string;
    };

    const firstShift = openCashShift({
      opening_counted_amount: 500,
      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 300,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: firstShift.id,
    });

    closeCashShift({
      shift_id: firstShift.id,
      closing_counted_amount: 800,
      left_for_next_shift: 200,
      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 200,
      opened_by: 1,
    });

    createCashMovement({
      type: 'expense',
      direction: 'out',
      amount: 50,
      payment_method: 'store_cash',
      created_by: 1,
      shift_id: secondShift.id,
    });

    const summary = getCashShiftDaySummary({
      business_date: dayRow.day,
      user_id: 1,
    });

    expect(summary.shifts_count).toBe(2);
    expect(summary.closed_shifts_count).toBe(1);

    expect(summary.has_open_shift).toBe(true);
    expect(summary.all_closed).toBe(false);

    expect(summary.first_shift_id).toBe(firstShift.id);

    expect(summary.last_shift_id).toBe(secondShift.id);

    expect(summary.opening_drawer_balance).toBe(500);

    expect(summary.cash_in).toBe(300);
    expect(summary.cash_out).toBe(50);

    expect(summary.balance_before_handover).toBe(150);

    expect(summary.ending_drawer_balance).toBe(150);
  });

  it.each([
    {
      season: 'summer transition',
      openedAt: '2026-04-23 21:30:00',
      closedAt: '2026-04-23 22:30:00',
      businessDate: '2026-04-23',
    },
    {
      season: 'winter transition',
      openedAt: '2026-10-29 20:30:00',
      closedAt: '2026-10-29 21:30:00',
      businessDate: '2026-10-29',
    },
    {
      season: 'normal winter night',
      openedAt: '2026-12-10 22:30:00',
      closedAt: '2026-12-10 23:30:00',
      businessDate: '2026-12-11',
    },
  ])('preserves elapsed shift duration during $season', (scenario) => {
    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: 1,
    });

    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 0,
      left_for_next_shift: 0,
      closed_by: 1,
    });

    getDb()
      .prepare(
        `
        UPDATE cash_shifts
        SET
          opened_at = ?,
          closed_at = ?,
          business_date = ?
        WHERE id = ?
      `,
      )
      .run(
        scenario.openedAt,
        scenario.closedAt,
        scenario.businessDate,
        shift.id,
      );

    const result = listCashShifts({
      status: 'closed',
      date_from: scenario.businessDate,
      date_to: scenario.businessDate,
    });

    expect(result.total).toBe(1);

    expect(result.rows[0]).toMatchObject({
      id: shift.id,
      duration_minutes: 60,
      business_date: scenario.businessDate,
    });
  });

  it('lists shift history with operational drawer totals', () => {
    const firstShift = openCashShift({
      opening_counted_amount: 500,

      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',

      direction: 'in',

      amount: 200,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: firstShift.id,
    });

    createCashMovement({
      type: 'expense',

      direction: 'out',

      amount: 50,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: firstShift.id,
    });

    closeCashShift({
      shift_id: firstShift.id,

      closing_counted_amount: 650,

      left_for_next_shift: 100,

      closed_by: 1,
    });

    const secondShift = openCashShift({
      opening_counted_amount: 100,

      opened_by: 1,
    });

    const all = listCashShifts({
      status: 'all',
    });

    expect(all.total).toBe(2);

    expect(all.rows[0].id).toBe(secondShift.id);

    const closed = listCashShifts({
      status: 'closed',
    });

    expect(closed.total).toBe(1);

    expect(closed.rows[0].id).toBe(firstShift.id);

    expect(closed.rows[0].cash_in).toBe(200);

    expect(closed.rows[0].cash_out).toBe(50);

    expect(closed.rows[0].safe_transfer_amount).toBe(550);

    expect(closed.rows[0].pending_variance_count).toBe(0);
  });

  it('returns complete shift details', () => {
    const shift = openCashShift({
      opening_counted_amount: 300,

      opened_by: 1,
    });

    createCashMovement({
      type: 'sale',

      direction: 'in',

      amount: 150,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: shift.id,
    });

    createCashMovement({
      type: 'expense',

      direction: 'out',

      amount: 25,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: shift.id,
    });

    closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 425,

      left_for_next_shift: 100,

      closed_by: 1,
    });

    const details = getCashShiftDetails(shift.id);

    expect(details.shift.id).toBe(shift.id);

    expect(details.shift.status).toBe('closed');

    expect(details.preview.cash_in).toBe(150);

    expect(details.preview.cash_out).toBe(25);

    expect(details.preview.expected_closing_amount).toBe(425);

    expect(details.movements.length).toBeGreaterThanOrEqual(4);

    expect(details.variances).toHaveLength(0);
  });

  it('filters and paginates shift history by user', () => {
    const db = getDb();

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )

    VALUES (
      ?,
      ?,
      ?,
      'cashier',
      1
    )
    `,
    ).run('History Cashier', 'history_cashier', 'x');

    const cashier = db
      .prepare(
        `
      SELECT id

      FROM users

      WHERE username =
        'history_cashier'
      `,
      )
      .get() as {
      id: number;
    };

    const first = openCashShift({
      opening_counted_amount: 100,

      opened_by: 1,
    });

    closeCashShift({
      shift_id: first.id,

      closing_counted_amount: 100,

      left_for_next_shift: 100,

      closed_by: 1,
    });

    const second = openCashShift({
      opening_counted_amount: 100,

      opened_by: cashier.id,
    });

    closeCashShift({
      shift_id: second.id,

      closing_counted_amount: 100,

      left_for_next_shift: 100,

      closed_by: cashier.id,
    });

    const adminRows = listCashShifts({
      user_id: 1,
    });

    expect(adminRows.total).toBe(1);

    expect(adminRows.rows[0].id).toBe(first.id);

    const cashierRows = listCashShifts({
      user_id: cashier.id,
    });

    expect(cashierRows.total).toBe(1);

    expect(cashierRows.rows[0].id).toBe(second.id);

    const firstPage = listCashShifts({
      limit: 1,
      offset: 0,
    });

    const secondPage = listCashShifts({
      limit: 1,
      offset: 1,
    });

    expect(firstPage.total).toBe(2);

    expect(firstPage.rows).toHaveLength(1);

    expect(secondPage.rows).toHaveLength(1);

    expect(firstPage.rows[0].id).not.toBe(secondPage.rows[0].id);
  });

  it('filters and paginates shift variances by user', () => {
    const db = getDb();

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )

    VALUES (
      ?,
      ?,
      ?,
      'cashier',
      1
    )
    `,
    ).run('Variance Filter Cashier', 'variance_filter_cashier', 'x');

    const cashier = db
      .prepare(
        `
      SELECT id

      FROM users

      WHERE username =
        'variance_filter_cashier'
      `,
      )
      .get() as {
      id: number;
    };

    const first = openCashShift({
      opening_counted_amount: 500,

      opened_by: 1,
    });

    closeCashShift({
      shift_id: first.id,

      closing_counted_amount: 450,

      left_for_next_shift: 450,

      closed_by: 1,
    });

    const second = openCashShift({
      opening_counted_amount: 400,

      opened_by: cashier.id,
    });

    const adminVariances = listCashShiftVariances({
      status: 'all',
      user_id: 1,
    });

    expect(adminVariances.total).toBe(1);

    expect(adminVariances.rows[0].shift_id).toBe(first.id);

    const cashierVariances = listCashShiftVariances({
      status: 'all',

      user_id: cashier.id,
    });

    expect(cashierVariances.total).toBe(1);

    expect(cashierVariances.rows[0].shift_id).toBe(second.id);

    const pageOne = listCashShiftVariances({
      status: 'all',
      limit: 1,
      offset: 0,
    });

    const pageTwo = listCashShiftVariances({
      status: 'all',
      limit: 1,
      offset: 1,
    });

    expect(pageOne.total).toBe(2);

    expect(pageOne.rows).toHaveLength(1);

    expect(pageTwo.rows).toHaveLength(1);
  });

  it('preserves cent precision through shift opening and closing', () => {
    const shift = openCashShift({
      opening_counted_amount: 500.25,

      opened_by: 1,
    });

    createCashMovement({
      type: 'expense',

      direction: 'out',

      amount: 100.05,

      payment_method: 'store_cash',

      created_by: 1,

      shift_id: shift.id,
    });

    const preview = getCashShiftExpectedBalance(shift.id);

    expect(preview.expected_closing_amount).toBe(400.2);

    const closed = closeCashShift({
      shift_id: shift.id,

      closing_counted_amount: 400.2,

      left_for_next_shift: 400.2,

      closed_by: 1,
    });

    expect(closed.closing_counted_amount).toBe(400.2);

    expect(closed.left_for_next_shift).toBe(400.2);
  });

  it('attributes an open shift only to its cashier or an admin', () => {
    const db = getDb();

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, 'cashier', 1)
    `,
    ).run('Attribution Cashier One', 'attribution_cashier_one', 'x');

    db.prepare(
      `
    INSERT INTO users (
      name,
      username,
      password,
      role,
      is_active
    )
    VALUES (?, ?, ?, 'cashier', 1)
    `,
    ).run('Attribution Cashier Two', 'attribution_cashier_two', 'x');

    const firstCashier = db
      .prepare(
        `
      SELECT id
      FROM users
      WHERE username = 'attribution_cashier_one'
      `,
      )
      .get() as { id: number };

    const secondCashier = db
      .prepare(
        `
      SELECT id
      FROM users
      WHERE username = 'attribution_cashier_two'
      `,
      )
      .get() as { id: number };

    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: firstCashier.id,
    });

    expect(getAttributableOpenCashShift(firstCashier.id)?.id).toBe(shift.id);

    expect(getAttributableOpenCashShift(1)?.id).toBe(shift.id);

    expect(getAttributableOpenCashShift(secondCashier.id)).toBeNull();
  });

  it.each([
    {
      scenario: 'opening surplus',
      openingAmount: 600,
      leftForNext: 400,
      kind: 'surplus',
      difference: 100,
      safeBefore: 200,
      safeAfter: 100,
      direction: 'out',
    },
    {
      scenario: 'opening shortage',
      openingAmount: 450,
      leftForNext: 300,
      kind: 'shortage',
      difference: 50,
      safeBefore: 150,
      safeAfter: 200,
      direction: 'in',
    },
  ] as const)(
    'reverses rejected $scenario without affecting profit or closed shifts',
    ({
      openingAmount,
      leftForNext,
      kind,
      difference,
      safeBefore,
      safeAfter,
      direction,
    }) => {
      const db = getDb();

      // Shift A: hand over 500.
      const shiftA = openCashShift({
        opening_counted_amount: 500,
        opened_by: 1,
      });

      closeCashShift({
        shift_id: shiftA.id,
        closing_counted_amount: 500,
        left_for_next_shift: 500,
        closed_by: 1,
      });

      // Shift B: incorrect opening count.
      const shiftB = openCashShift({
        opening_counted_amount: openingAmount,
        opened_by: 1,
      });

      expect(shiftB.expected_opening_amount).toBe(500);
      expect(shiftB.opening_difference).toBe(
        kind === 'surplus' ? difference : -difference,
      );

      const variance = listCashShiftVariances({
        status: 'pending',
      }).rows.find(
        (row) => row.shift_id === shiftB.id && row.stage === 'opening',
      );

      expect(variance).toBeTruthy();
      expect(variance!.kind).toBe(kind);
      expect(Number(variance!.amount)).toBe(difference);

      // Close shift B and transfer the remainder to safe.
      closeCashShift({
        shift_id: shiftB.id,
        closing_counted_amount: openingAmount,
        left_for_next_shift: leftForNext,
        closed_by: 1,
      });

      const drawerBefore = getCashSummary({
        payment_method: 'store_cash',
      }).balance;

      const safeBalanceBefore = getCashSummary({
        payment_method: 'store_safe',
      }).balance;

      expect(drawerBefore).toBe(leftForNext);
      expect(safeBalanceBefore).toBe(safeBefore);

      const historyA = getCashShiftDetails(shiftA.id);
      const historyB = getCashShiftDetails(shiftB.id);

      const profitBefore = getReportsSummary().summary.final_net_profit;

      // Reject the opening variance and reverse the adjustment.
      const resolved = resolveCashShiftVariance({
        variance_id: variance!.id,
        resolution_type: 'rejected',
        resolution_notes: 'Incorrect opening count',
        reversal_account: 'store_safe',
        resolved_by: 1,
      });

      expect(resolved.status).toBe('resolved');
      expect(resolved.resolution_type).toBe('rejected');

      // Cash drawer remains unchanged.
      expect(
        getCashSummary({
          payment_method: 'store_cash',
        }).balance,
      ).toBe(drawerBefore);

      // Safe account receives the opposite movement.
      expect(
        getCashSummary({
          payment_method: 'store_safe',
        }).balance,
      ).toBe(safeAfter);

      // No effect on final profit.
      const reportsAfter = getReportsSummary();

      expect(reportsAfter.summary.final_net_profit).toBe(profitBefore);

      expect(reportsAfter.summary.approved_opening_surplus).toBe(0);
      expect(reportsAfter.summary.approved_opening_shortage).toBe(0);

      // Verify recorded financial reversal.
      const reversal = db
        .prepare(
          `
          SELECT *
          FROM cash_movements
          WHERE reference_type = 'cash_shift_variance_reversal'
            AND reference_id = ?
          `,
        )
        .all(variance!.id) as Array<{
        direction: string;
        amount: number;
        payment_method: string;
        shift_id: number | null;
      }>;

      expect(reversal).toHaveLength(1);
      expect(reversal[0].direction).toBe(direction);
      expect(Number(reversal[0].amount)).toBe(difference);
      expect(reversal[0].payment_method).toBe('store_safe');
      expect(reversal[0].shift_id).toBeNull();

      // Historical shift figures must remain unchanged.
      const afterA = getCashShiftDetails(shiftA.id);
      const afterB = getCashShiftDetails(shiftB.id);

      expect(afterA.sales_summary).toEqual(historyA.sales_summary);
      expect(afterA.operations_summary).toEqual(historyA.operations_summary);

      expect(afterB.sales_summary).toEqual(historyB.sales_summary);
      expect(afterB.operations_summary).toEqual(historyB.operations_summary);

      // The same variance cannot be reversed twice.
      expect(() =>
        resolveCashShiftVariance({
          variance_id: variance!.id,
          resolution_type: 'rejected',
          resolution_notes: 'Duplicate reversal',
          reversal_account: 'store_safe',
          resolved_by: 1,
        }),
      ).toThrow('تمت مراجعة فرق الشفت بالفعل');
    },
  );
});
