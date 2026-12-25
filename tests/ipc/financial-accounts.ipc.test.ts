import { registerCashIpc } from '../../src/main/ipc/cash.ipc';
import { registerReportsIpc } from '../../src/main/ipc/reports.ipc';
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
  setUserPermissions,
} from '../../src/main/database/repositories/user.repo';
import { startAuthSession } from '../../src/main/auth-session';
import { registerSettingsIpc } from '../../src/main/ipc/settings.ipc';
import {
  createCashMovement,
  resolveCashAccount,
} from '../../src/main/database/repositories/cash.repo';
import { listFinancialAccounts } from '../../src/main/database/repositories/financial-accounts.repo';
import { buildSelectiveBackupPackage } from '../../src/main/database/selective-backup';
import { restoreSelectiveBackupPackage } from '../../src/main/database/selective-restore';
import {
  FINANCIAL_ACCOUNT_REGISTRY_BACKUP_KEY,
  type FinancialAccount,
} from '../../src/shared/financial-account-registry';
import { EMPTY_TRANSFER_FEE_RULE } from '../../src/shared/transfer-fee-rules';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';
import { CASH_ACCOUNT_KEYS } from '../../src/shared/cash-accounts';
const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
function client(userId?: number) {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;
  if (userId !== undefined) startAuthSession(event, userId);
  return event;
}
async function invoke<T = unknown>(
  event: IpcMainInvokeEvent,
  channel: string,
  input?: unknown,
): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('Missing handler ' + channel);
  return (await handler(event, input)) as T;
}
const account = {
  name: 'Bank 2',
  kind: 'bank',
  transfer_fee: { ...EMPTY_TRANSFER_FEE_RULE, percent: 0.1, max: 20 },
};
const snapshot = () =>
  Object.fromEntries(
    [
      'cash_movements',
      'sales',
      'purchase_invoices',
      'expenses',
      'cash_shifts',
    ].map((table) => [
      table,
      getDb().prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ]),
  );
function clearSettings() {
  getDb()
    .prepare('DELETE FROM app_settings WHERE key=?')
    .run(PAYMENT_METHOD_SETTINGS_KEY);
}
describe('financial account registry V22B', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerSettingsIpc();
    registerCashIpc();
    registerReportsIpc();
  });
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    clearSettings();
  }, 30000);
  afterAll(() => {
    clearSettings();
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });
  it('seeds the six original codes, retains names/fees and creates a pending independent definition without changing balances', async () => {
    const adminId = findUserByUsername('admin')!.id;
    const admin = client(adminId);
    const methods = defaultPaymentMethodSettings();
    methods.owner_bank = {
      enabled: true,
      label: 'InstaPay',
      transfer_fee: account.transfer_fee,
    };
    await invoke(admin, 'settings:save-payment-methods', methods);
    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 1000,
      payment_method: 'owner_bank',
      created_by: adminId,
      reference_type: 'test_seed',
    });
    const before = snapshot();
    const rows = await invoke<FinancialAccount[]>(
      admin,
      'settings:list-financial-accounts',
    );
    expect(rows.map((row) => row.code)).toEqual([...CASH_ACCOUNT_KEYS]);
    expect(rows.find((row) => row.code === 'owner_bank')).toMatchObject({
      name: 'InstaPay',
      kind: 'bank',
      transfer_fee: account.transfer_fee,
    });
    const saved = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      account,
    );
    expect(saved).toMatchObject({
      ...account,
      status: 'pending',
      is_system: false,
    });
    expect(saved.code).toMatch(/^fa_[0-9a-f]{32}$/);
    await expect(
      invoke(admin, 'settings:create-financial-account', {
        ...account,
        name: '  bank 2  ',
      }),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'settings:create-financial-account', {
        ...account,
        status: 'system',
      }),
    ).rejects.toThrow();
    for (const code of [0, 9, 31, 127, 0x202a, 0x202e, 0x2066, 0x2069]) {
      await expect(
        invoke(admin, 'settings:create-financial-account', {
          ...account,
          name: 'Invalid' + String.fromCharCode(code) + 'Name',
        }),
      ).rejects.toThrow();
    }
    const updated = await invoke<FinancialAccount>(
      admin,
      'settings:update-financial-account',
      { code: saved.code, account: { ...account, name: 'Bank 3' } },
    );
    expect(updated.code).toBe(saved.code);
    expect(updated.name).toBe('Bank 3');
    await expect(
      invoke(admin, 'settings:update-financial-account', {
        code: 'store_cash',
        account,
      }),
    ).rejects.toThrow();
    expect(resolveCashAccount('bank_transfer')).toBe('owner_bank');
    expect(resolveCashAccount(saved.code)).toBe(saved.code);
    expect(() =>
      createCashMovement({
        type: 'deposit',
        direction: 'in',
        amount: 10,
        payment_method: saved.code,
        created_by: adminId,
      }),
    ).toThrow();
    expect(() =>
      getDb()
        .prepare(
          "INSERT INTO cash_movements(type,amount,direction,payment_method) VALUES('deposit',10,'in',?)",
        )
        .run(saved.code),
    ).toThrow();
    expect(snapshot()).toEqual(before);
    // ERP_FINANCE_REGRESSION_V23E: editing a built-in account now produces a dedicated audit entry.
    const accountLogs = getDb()
      .prepare(
        "SELECT action, entity_id, details FROM activity_logs WHERE entity='financial_accounts' ORDER BY id",
      )
      .all() as Array<{ action: string; entity_id: number; details: string }>;
    const bank = rows.find((row) => row.code === 'owner_bank')!;
    expect(
      accountLogs.map(({ action, entity_id }) => ({ action, entity_id })),
    ).toEqual([
      { action: 'financial_account_updated', entity_id: bank.id },
      { action: 'financial_account_created', entity_id: saved.id },
      { action: 'financial_account_updated', entity_id: saved.id },
    ]);
    expect(JSON.parse(accountLogs[0].details)).toMatchObject({
      before: { code: 'owner_bank', payment_enabled: true },
      after: bank,
    });
    expect(JSON.parse(accountLogs[1].details)).toMatchObject({ after: saved });
    expect(JSON.parse(accountLogs[2].details)).toMatchObject({
      before: saved,
      after: updated,
    });
  });
  it('rejects unauthenticated and cashier requests and rolls back on audit failure', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const cashier = client(
      createUser(
        'Registry Cashier',
        'registry_cashier',
        'Cashier1234',
        'cashier',
      ).id,
    );
    await expect(
      invoke(client(), 'settings:list-financial-accounts'),
    ).rejects.toThrow();
    await expect(
      invoke(cashier, 'settings:list-financial-accounts'),
    ).rejects.toThrow();
    await expect(
      invoke(cashier, 'settings:create-financial-account', account),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'settings:create-financial-account', {
        ...account,
        transfer_fee: { percent: 1, fixed: 0, min: 5, max: 1 },
      }),
    ).rejects.toThrow();
    const db = getDb();
    db.exec(
      "CREATE TRIGGER fail_registry_audit BEFORE INSERT ON activity_logs WHEN NEW.action='financial_account_created' BEGIN SELECT RAISE(ABORT,'Audit failed'); END;",
    );
    try {
      await expect(
        invoke(admin, 'settings:create-financial-account', account),
      ).rejects.toThrow();
      expect(listFinancialAccounts()).toHaveLength(6);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_registry_audit');
    }
  });
  it('preserves pending account codes and rules in selective store settings and resets the registry safely', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const emptyBackup = buildSelectiveBackupPackage({
      sections: ['store_settings'],
      appVersion: '3.3.4',
    });
    const saved = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      account,
    );
    const backup = buildSelectiveBackupPackage({
      sections: ['store_settings'],
      appVersion: '3.3.4',
    });
    expect(
      JSON.parse(
        backup.data.store_settings!.settings[
          FINANCIAL_ACCOUNT_REGISTRY_BACKUP_KEY
        ],
      ),
    ).toEqual([{ code: saved.code, ...account }]);
    for (const candidate of [emptyBackup, backup]) {
      const section = candidate.data.store_settings!;
      expect(section.counts.settings).toBe(
        Object.keys(section.settings).length,
      );
      expect(candidate.manifest.counts.store_settings).toBe(
        section.counts.settings,
      );
    }
    resetDatabaseData();
    expect(listFinancialAccounts()).toHaveLength(6);
    restoreSelectiveBackupPackage(
      backup,
      ['store_settings'],
      findUserByUsername('admin')!.id,
    );
    expect(
      listFinancialAccounts().find((row) => row.code === saved.code),
    ).toMatchObject({ ...account, status: 'pending' });
    const invalid = structuredClone(backup);
    invalid.data.store_settings!.settings[
      FINANCIAL_ACCOUNT_REGISTRY_BACKUP_KEY
    ] = JSON.stringify([{ code: 'store_cash', ...account }]);
    expect(() =>
      restoreSelectiveBackupPackage(
        invalid,
        ['store_settings'],
        findUserByUsername('admin')!.id,
      ),
    ).toThrow();
    expect(
      listFinancialAccounts().find((row) => row.code === saved.code),
    ).toBeDefined();
    restoreSelectiveBackupPackage(
      emptyBackup,
      ['store_settings'],
      findUserByUsername('admin')!.id,
    );
    expect(listFinancialAccounts()).toHaveLength(6);
  });

  // ERP_FINANCE_LIFECYCLE_V23C
  it('deletes only unused custom accounts, keeps audit snapshots, and protects historical movements', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const unused = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      { ...account, name: 'Unused V23C' },
    );
    await expect(
      invoke(client(), 'settings:delete-financial-account', unused.code),
    ).rejects.toThrow();
    await invoke(admin, 'settings:delete-financial-account', unused.code);
    expect(
      listFinancialAccounts().some((row) => row.code === unused.code),
    ).toBe(false);
    const audit = getDb()
      .prepare(
        "SELECT details FROM activity_logs WHERE action='financial_account_deleted' AND entity_id=?",
      )
      .get(unused.id) as { details: string };
    expect(JSON.parse(audit.details).before.name).toBe('Unused V23C');
    await expect(
      invoke(admin, 'settings:delete-financial-account', 'store_cash'),
    ).rejects.toThrow();
    const used = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      { ...account, name: 'Used V23C', payment_enabled: true },
    );
    await invoke(admin, 'cash:create-movement', {
      type: 'deposit',
      amount: 10,
      payment_method: used.code,
    });
    await invoke(admin, 'cash:create-movement', {
      type: 'withdraw',
      amount: 10,
      payment_method: used.code,
    });
    await expect(
      invoke(admin, 'settings:delete-financial-account', used.code),
    ).rejects.toThrow();
    expect(listFinancialAccounts().some((row) => row.code === used.code)).toBe(
      true,
    );
  });
  it('returns all permitted ledger balances in one request and keeps disabled accounts and private balances separate', async () => {
    const adminId = findUserByUsername('admin')!.id;
    const admin = client(adminId);
    const cashierUser = createUser(
      'V22E Cashier',
      'v22e_cashier',
      'Cashier1234',
      'cashier',
    );
    setUserPermissions(cashierUser.id, [
      'cash.manage',
      'reports.view',
      'costs.view',
    ]);
    const cashier = client(cashierUser.id);
    const visible = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      {
        ...account,
        name: 'Visible Bank',
        payment_enabled: true,
        cashier_enabled: true,
      },
    );
    const hidden = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      {
        ...account,
        name: 'Private Bank',
        payment_enabled: true,
        cashier_enabled: false,
      },
    );
    const methods = defaultPaymentMethodSettings();
    methods.owner_bank = {
      enabled: true,
      label: 'Private system bank',
      cashier_enabled: false,
    };
    await invoke(admin, 'settings:save-payment-methods', methods);
    for (const [payment_method, amount] of [
      [visible.code, 100.25],
      [hidden.code, 222],
      ['owner_bank', 333],
      ['store_safe', 444],
      ['fawry_machine', 5.1],
    ] as const) {
      await invoke(admin, 'cash:create-movement', {
        type: 'deposit',
        amount,
        payment_method,
      });
    }
    await invoke(admin, 'settings:update-financial-account', {
      code: visible.code,
      account: {
        ...account,
        name: 'Visible Bank',
        payment_enabled: false,
        cashier_enabled: true,
      },
    });
    await invoke(admin, 'cash:create-movement', {
      type: 'withdraw',
      amount: 0.25,
      payment_method: visible.code,
    });
    type Balance = { value: string; label: string; balance: number };
    const all = await invoke<Balance[]>(admin, 'cash:account-balances');
    expect(all).toHaveLength(8);
    expect(all.find((row) => row.value === visible.code)).toMatchObject({
      label: 'Visible Bank',
      balance: 100,
    });
    expect(all.find((row) => row.value === 'store_cash')?.balance).toBe(0);
    for (const row of all) {
      const one = await invoke<{ balance: number }>(admin, 'cash:summary', {
        payment_method: row.value,
      });
      expect(row.balance).toBe(one.balance);
    }
    const accessible = await invoke<Balance[]>(
      cashier,
      'cash:account-balances',
    );
    expect(accessible.map((row) => row.value)).not.toContain(hidden.code);
    expect(accessible.map((row) => row.value)).not.toContain('store_safe');
    expect(accessible.map((row) => row.value)).not.toContain('owner_bank');
    expect(accessible.find((row) => row.value === visible.code)?.balance).toBe(
      100,
    );
    await expect(invoke(client(), 'cash:account-balances')).rejects.toThrow();
    const report = await invoke<{
      cashAccounts: Array<{ payment_method: string; balance: number }>;
      cashAccountsTotalBalance: number;
    }>(cashier, 'reports:summary', {});
    expect(report.cashAccounts.map((row) => row.payment_method)).not.toContain(
      hidden.code,
    );
    expect(report.cashAccounts.map((row) => row.payment_method)).not.toContain(
      'store_safe',
    );
    expect(report.cashAccounts.map((row) => row.payment_method)).not.toContain(
      'owner_bank',
    );
    expect(report.cashAccountsTotalBalance).toBe(105.1);
    const next = {
      ...methods,
      owner_cash: { ...methods.owner_cash, label: ' visible bank ' },
    };
    await expect(
      invoke(admin, 'settings:save-payment-methods', next),
    ).rejects.toThrow('اسم الحساب المالي موجود بالفعل');
    await expect(
      invoke(admin, 'settings:save-payment-methods', {
        ...methods,
        owner_cash: { ...methods.owner_cash, label: 'Private system bank' },
      }),
    ).rejects.toThrow('اسم الحساب المالي موجود بالفعل');
    expect(
      (await invoke<Balance[]>(admin, 'cash:account-balances')).find(
        (row) => row.value === 'owner_cash',
      )?.label,
    ).not.toBe('visible bank');
  });

  it('exposes custom ledger movements only through the permitted administrative cash flow', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const cashier = client(
      createUser(
        'Cash Registry User',
        'cash_registry_user',
        'Cashier1234',
        'cashier',
      ).id,
    );
    const saved = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      { ...account, payment_enabled: true },
    );
    await invoke(admin, 'cash:create-movement', {
      type: 'deposit',
      amount: 100.25,
      payment_method: saved.code,
    });
    const summary = await invoke<{ balance: number }>(admin, 'cash:summary', {
      payment_method: saved.code,
    });
    expect(summary.balance).toBeCloseTo(100.25, 6);
    const hidden = await invoke<{ balance: number }>(cashier, 'cash:summary', {
      payment_method: saved.code,
    });
    expect(hidden.balance).toBe(0);
    await expect(
      invoke(cashier, 'cash:create-movement', {
        type: 'deposit',
        amount: 10,
        payment_method: saved.code,
      }),
    ).rejects.toThrow();
    await invoke(admin, 'cash:transfer', {
      from_account: saved.code,
      to_account: 'owner_bank',
      amount: 20,
    });
    expect(
      (
        await invoke<{ balance: number }>(admin, 'cash:summary', {
          payment_method: saved.code,
        })
      ).balance,
      // 20 تحويل + 0.02 رسوم حسب نسبة الحساب.
    ).toBeCloseTo(80.23, 6);
    expect(
      (
        await invoke<{ balance: number }>(admin, 'cash:summary', {
          payment_method: 'owner_bank',
        })
      ).balance,
    ).toBeCloseTo(20, 6);
  });

  // ERP_FINANCE_RESTORE_REGRESSION_V23G
  it('preserves referenced accounts during settings restore without changing financial records', async () => {
    const { restorePendingFinancialAccounts } =
      await import('../../src/main/database/repositories/financial-accounts.repo');

    const admin = client(findUserByUsername('admin')!.id);

    const makeAccount = (name: string) =>
      invoke<FinancialAccount>(admin, 'settings:create-financial-account', {
        ...account,
        name,
        payment_enabled: true,
      });

    const unused = await makeAccount('Restore unused');
    const used = await makeAccount('Restore used');
    const historical = await makeAccount('Restore historical');

    await invoke(admin, 'cash:create-movement', {
      type: 'deposit',
      amount: 100,
      payment_method: used.code,
    });

    await invoke(admin, 'cash:create-movement', {
      type: 'withdraw',
      amount: 100,
      payment_method: used.code,
    });

    const db = getDb();

    db.exec('CREATE TABLE v23g_test_references (payload TEXT NOT NULL)');

    try {
      db.prepare('INSERT INTO v23g_test_references(payload) VALUES (?)').run(
        JSON.stringify({
          payment_method: historical.code,
          cancelled: true,
        }),
      );

      const before = snapshot();

      await expect(
        invoke(admin, 'settings:delete-financial-account', historical.code),
      ).rejects.toThrow();

      restorePendingFinancialAccounts(JSON.stringify([]));

      const codes = listFinancialAccounts().map((row) => row.code);

      expect(codes).not.toContain(unused.code);
      expect(codes).toContain(used.code);
      expect(codes).toContain(historical.code);

      expect(snapshot()).toEqual(before);
    } finally {
      db.exec('DROP TABLE v23g_test_references');
    }
  });

  // ERP_FINANCE_REPORT_PRIVACY_REGRESSION_V23H
  it('protects private collection breakdowns without changing report totals', async () => {
    const adminId = findUserByUsername('admin')!.id;
    const admin = client(adminId);

    const user = createUser(
      'Report Privacy Cashier',
      'v23h_cashier',
      'Cashier1234',
      'cashier',
    );

    setUserPermissions(user.id, ['reports.view']);
    const cashier = client(user.id);

    const visible = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      {
        ...account,
        name: 'Public V23H',
        payment_enabled: true,
        cashier_enabled: true,
      },
    );

    const hidden = await invoke<FinancialAccount>(
      admin,
      'settings:create-financial-account',
      {
        ...account,
        name: 'Private V23H',
        payment_enabled: true,
        cashier_enabled: false,
      },
    );

    const methods = defaultPaymentMethodSettings();

    methods.owner_bank = {
      enabled: true,
      label: 'Private legacy bank',
      cashier_enabled: false,
    };

    await invoke(admin, 'settings:save-payment-methods', methods);

    for (const [payment_method, amount] of [
      [visible.code, 120],
      [hidden.code, 230],
      ['owner_bank', 340],
    ] as const) {
      createCashMovement({
        type: 'customer_payment',
        direction: 'in',
        amount,
        payment_method,
        created_by: adminId,
      });
    }

    type Report = {
      paymentMethods: Array<{
        payment_method: string;
        count: number;
        total: number;
      }>;
    };

    const full = await invoke<Report>(admin, 'reports:summary', {});

    const limited = await invoke<Report>(cashier, 'reports:summary', {});

    const totals = (report: Report) =>
      Object.fromEntries(
        report.paymentMethods.map((row) => [row.payment_method, row.total]),
      );

    expect(totals(full)[visible.code]).toBe(120);
    expect(totals(full)[hidden.code]).toBe(230);
    expect(totals(full).bank_transfer).toBe(340);

    expect(totals(limited)[visible.code]).toBe(120);
    expect(totals(limited)).not.toHaveProperty(hidden.code);
    expect(totals(limited)).not.toHaveProperty('bank_transfer');

    const publicFields = (report: Report) =>
      Object.fromEntries(
        Object.entries(report).filter(
          ([key]) =>
            ![
              'paymentMethods',
              'cashAccounts',
              'cashAccountsTotalBalance',
            ].includes(key),
        ),
      );

    expect(publicFields(limited)).toEqual(publicFields(full));
  });
});
