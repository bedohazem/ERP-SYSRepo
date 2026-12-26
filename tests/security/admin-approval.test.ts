import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';

import {
  createActivityLog,
  listActivityLogs,
} from '../../src/main/database/repositories/activity.repo';

import {
  requireAdminApproval,
  requireAdminApprovalForActor,
  requireAdminPassword,
} from '../../src/main/ipc/permission-helper';

describe('admin approval identity', () => {
  let cashierId = 0;

  beforeEach(() => {
    closeDb();

    getDb();

    resetDatabaseData();

    cashierId = createUser(
      'Approval Cashier',
      'approval_cashier',
      'Cashier234',
      'cashier',
    ).id;
  }, 30_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('locks approvals for a minute after five wrong passwords and logs them', () => {
    const admin = findUserByUsername('admin')!;
    const cashier = { id: cashierId, role: 'cashier' };
    const adminPassword = process.env.ERP_TEST_ADMIN_PASSWORD || 'Admin1234';
    let now = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    const approve = (password: string) =>
      requireAdminApprovalForActor(cashier, 'admin', password);
    const failedLogs = () =>
      getDb()
        .prepare(
          `SELECT user_id, details FROM activity_logs
           WHERE action = 'admin_approval_failed' ORDER BY id`,
        )
        .all() as Array<{ user_id: number; details: string }>;

    // نجاح في النص يصفّر العدّاد.
    for (let i = 0; i < 4; i += 1) {
      expect(() => approve('Wrong234')).toThrow('غير صحيحة');
    }
    expect(approve(adminPassword).id).toBe(admin.id);

    for (let i = 0; i < 4; i += 1) {
      expect(() => approve('Wrong234')).toThrow(
        'بيانات اعتماد المدير غير صحيحة',
      );
    }
    expect(() => approve('Wrong234')).toThrow('بعد 60 ثانية');

    // مقفول حتى مع الباسورد الصح، ومن غير تسجيل زيادة.
    now += 30_000;
    expect(() => approve(adminPassword)).toThrow('بعد 30 ثانية');
    expect(failedLogs()).toHaveLength(9);
    expect(failedLogs()[8].user_id).toBe(cashierId);
    expect(failedLogs()[8].details).not.toContain('Wrong234');

    // المدير نفسه مش متأثر بقفل الكاشير.
    expect(requireAdminPassword(admin.id, adminPassword).id).toBe(admin.id);

    now += 30_000;
    expect(approve(adminPassword).id).toBe(admin.id);
  });

  it('locks an admin confirming with wrong passwords', () => {
    const admin = findUserByUsername('admin')!;
    let now = 5_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    for (let i = 0; i < 4; i += 1) {
      expect(() => requireAdminPassword(admin.id, 'Wrong234')).toThrow(
        'كلمة مرور المدير غير صحيحة',
      );
    }
    // الخانة الفاضية مش محاولة.
    expect(() => requireAdminPassword(admin.id, '')).toThrow(
      'اكتب كلمة مرور المدير',
    );
    expect(() => requireAdminPassword(admin.id, 'Wrong234')).toThrow(
      'بعد 60 ثانية',
    );

    now += 60_000;
    expect(
      requireAdminPassword(
        admin.id,
        process.env.ERP_TEST_ADMIN_PASSWORD || 'Admin1234',
      ).id,
    ).toBe(admin.id);
  });

  it('returns exact approving admin identity', () => {
    const manager = createUser(
      'Manager Two',
      'manager_two',
      'Manager234',
      'admin',
    );

    const approval = requireAdminApproval(
      cashierId,
      'manager_two',
      'Manager234',
    );

    expect(approval.id).toBe(manager.id);

    expect(approval.username).toBe('manager_two');

    expect(approval.name).toBe('Manager Two');
  });

  it('rejects wrong approval credentials without revealing username existence', () => {
    createUser('Manager Two', 'manager_two', 'Manager234', 'admin');

    expect(() =>
      requireAdminApproval(cashierId, 'manager_two', 'Wrong234'),
    ).toThrow('بيانات اعتماد المدير غير صحيحة');

    expect(() =>
      requireAdminApproval(cashierId, 'missing_admin', 'Manager234'),
    ).toThrow('بيانات اعتماد المدير غير صحيحة');
  });

  it('returns current admin identity when confirming own password', () => {
    const admin = findUserByUsername('admin')!;

    const approval = requireAdminPassword(
      admin.id,

      process.env.ERP_TEST_ADMIN_PASSWORD || 'Admin1234',
    );

    expect(approval.id).toBe(admin.id);

    expect(approval.username).toBe(admin.username);
  });

  it('stores approving admin identity in activity log', () => {
    const actor = findUserByUsername('admin')!;

    const approver = createUser(
      'Approving Manager',
      'approving_manager',
      'Approve234',
      'admin',
    );

    createActivityLog({
      user_id: actor.id,

      approved_by: approver.id,

      action: 'test_sensitive_action',

      entity: 'tests',

      entity_id: 77,

      details: JSON.stringify({
        ok: true,
      }),
    });

    const result = listActivityLogs({
      search: 'Approving Manager',
    });

    expect(result.rows.length).toBeGreaterThan(0);

    const row = result.rows[0] as any;

    expect(Number(row.approved_by)).toBe(approver.id);

    expect(row.approved_by_name).toBe('Approving Manager');

    expect(row.approved_by_username).toBe('approving_manager');
  });
});
