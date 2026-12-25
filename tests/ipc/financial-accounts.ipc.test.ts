import { registerCashIpc } from '../../src/main/ipc/cash.ipc';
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
    expect(
      getDb()
        .prepare(
          "SELECT action FROM activity_logs WHERE entity='financial_accounts' ORDER BY id",
        )
        .all(),
    ).toEqual([
      { action: 'financial_account_created' },
      { action: 'financial_account_updated' },
    ]);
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
      account,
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
    ).toBeCloseTo(80.25, 6);
    expect(
      (
        await invoke<{ balance: number }>(admin, 'cash:summary', {
          payment_method: 'owner_bank',
        })
      ).balance,
    ).toBeCloseTo(20, 6);
  });
});
