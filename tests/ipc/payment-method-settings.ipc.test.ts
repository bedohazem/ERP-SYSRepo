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
import { registerExpenseIpc } from '../../src/main/ipc/expense.ipc';
import { registerCustomersIpc } from '../../src/main/ipc/customers.ipc';
import { registerPurchasesIpc } from '../../src/main/ipc/purchases.ipc';
import { registerSalesIpc } from '../../src/main/ipc/sales.ipc';
import { registerSuppliersIpc } from '../../src/main/ipc/suppliers.ipc';
import { createCashMovement } from '../../src/main/database/repositories/cash.repo';
import { cancelExpense } from '../../src/main/database/repositories/expense.repo';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';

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
  payload?: unknown,
): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('Missing handler: ' + channel);
  return (await handler(event, payload)) as T;
}
function clearSettings() {
  getDb()
    .prepare('DELETE FROM app_settings WHERE key = ?')
    .run(PAYMENT_METHOD_SETTINGS_KEY);
}

describe('payment method settings IPC', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerSettingsIpc();
    registerExpenseIpc();
    registerCustomersIpc();
    registerPurchasesIpc();
    registerSalesIpc();
    registerSuppliersIpc();
  });
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    clearSettings();
  }, 30_000);
  afterAll(() => {
    clearSettings();
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });
  it('requires the actual admin role for save, permits authenticated reads and rolls back on audit failure', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const cashier = client(
      createUser('Payment Cashier', 'payment_cashier', 'Cashier1234', 'cashier')
        .id,
    );
    // ERP_FINANCE_REGRESSION_V23E: capture real account snapshots before saving settings.
    type FinancialAccount =
      import('../../src/shared/financial-account-registry').FinancialAccount;
    const oldBank = (
      await invoke<FinancialAccount[]>(
        admin,
        'settings:list-financial-accounts',
      )
    ).find((row) => row.code === 'owner_bank');
    expect(oldBank).toBeDefined();
    const defaults = defaultPaymentMethodSettings();
    const next = {
      ...defaults,
      owner_bank: { enabled: false, label: 'InstaPay' },
    };
    await expect(
      invoke(client(), 'settings:get-payment-methods'),
    ).rejects.toThrow();
    expect(await invoke(cashier, 'settings:get-payment-methods')).toEqual(
      defaults,
    );
    await expect(
      invoke(cashier, 'settings:save-payment-methods', next),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'settings:save-payment-methods', {
        ...defaults,
        store_cash: { enabled: false, label: null },
      }),
    ).rejects.toThrow();
    expect(await invoke(admin, 'settings:save-payment-methods', next)).toEqual(
      next,
    );
    expect(await invoke(cashier, 'settings:get-payment-methods')).toEqual(next);
    const db = getDb();
    const newBank = (
      await invoke<FinancialAccount[]>(
        admin,
        'settings:list-financial-accounts',
      )
    ).find((row) => row.code === 'owner_bank');
    expect(newBank).toMatchObject({
      code: 'owner_bank',
      name: 'InstaPay',
      payment_enabled: false,
    });
    const logs = db
      .prepare(
        "SELECT action, entity_id, details FROM activity_logs WHERE entity='financial_accounts' ORDER BY id",
      )
      .all() as Array<{ action: string; entity_id: number; details: string }>;
    expect(
      logs.map(({ action, entity_id }) => ({ action, entity_id })),
    ).toEqual([
      { action: 'financial_account_disabled', entity_id: oldBank!.id },
    ]);
    expect(JSON.parse(logs[0].details)).toMatchObject({
      before: oldBank,
      after: newBank,
    });
    db.exec(
      "CREATE TRIGGER fail_payment_settings_audit BEFORE INSERT ON activity_logs WHEN NEW.action = 'financial_account_enabled' BEGIN SELECT RAISE(ABORT, 'Audit failed'); END;",
    );
    try {
      await expect(
        invoke(admin, 'settings:save-payment-methods', defaults),
      ).rejects.toThrow();
      expect(await invoke(admin, 'settings:get-payment-methods')).toEqual(next);
      const persistedBank = (
        await invoke<FinancialAccount[]>(
          admin,
          'settings:list-financial-accounts',
        )
      ).find((row) => row.code === 'owner_bank');
      expect(persistedBank).toEqual(newBank);
      expect(
        db
          .prepare(
            "SELECT action, entity_id, details FROM activity_logs WHERE entity='financial_accounts' ORDER BY id",
          )
          .all(),
      ).toEqual(logs);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_payment_settings_audit');
    }
  });
  it('blocks new disabled methods without changing historical expenses or cash, while old expenses can be reversed', async () => {
    const userId = findUserByUsername('admin')!.id;
    const admin = client(userId);
    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 100,
      payment_method: 'owner_bank',
      created_by: userId,
      reference_type: 'test_seed',
    });
    const expense = await invoke<{ id: number }>(admin, 'expenses:create', {
      title: 'Old bank expense',
      amount: 5.25,
      payment_method: 'owner_bank',
    });
    const db = getDb();
    const before = {
      expenses: db.prepare('SELECT * FROM expenses ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
    };
    await invoke(admin, 'settings:save-payment-methods', {
      ...defaultPaymentMethodSettings(),
      owner_bank: { enabled: false, label: 'InstaPay' },
    });
    await expect(
      invoke(admin, 'expenses:create', {
        title: 'New expense',
        amount: 5,
        payment_method: 'owner_bank',
      }),
    ).rejects.toThrow('معطلة');
    await expect(
      invoke(admin, 'customers:record-payment', {
        customer_id: 1,
        amount: 5,
        payment_method: 'bank_transfer',
      }),
    ).rejects.toThrow('معطلة');
    await expect(
      invoke(admin, 'suppliers:record-payment', {
        supplier_id: 1,
        amount: 5,
        payment_method: 'bank_transfer',
      }),
    ).rejects.toThrow('معطلة');
    await expect(
      invoke(admin, 'suppliers:create-advance', {
        supplier_id: 1,
        amount: 5,
        payment_method: 'owner_bank',
      }),
    ).rejects.toThrow('معطلة');
    expect(db.prepare('SELECT * FROM expenses ORDER BY id').all()).toEqual(
      before.expenses,
    );
    expect(
      db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
    ).toEqual(before.cash);
    expect(
      cancelExpense({
        id: expense.id,
        actor_id: userId,
        reason: 'Historical correction',
      }).success,
    ).toBe(true);
    expect(
      db
        .prepare('SELECT cancelled_at FROM expenses WHERE id = ?')
        .get(expense.id),
    ).toMatchObject({ cancelled_at: expect.any(String) });
  });
});
