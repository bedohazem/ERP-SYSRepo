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
import { startAuthSession } from '../../src/main/auth-session';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import { getCashSummary } from '../../src/main/database/repositories/cash.repo';
import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';
import { createSale } from '../../src/main/database/repositories/sales.repo';
import { registerSalesIpc } from '../../src/main/ipc/sales.ipc';

const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
const approval = {
  admin_username: 'admin',
  admin_password: 'Admin1234',
};
let admin: IpcMainInvokeEvent;
let cashier: IpcMainInvokeEvent;
let adminId: number;
let cashierId: number;
let shirt: number;

function client(userId: number) {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;
  startAuthSession(event, userId);
  return event;
}

const invoke = async (channel: string, payload: unknown, as = cashier) =>
  (await handlers.get(channel)!(as, payload)) as any;

function variant(barcode: string, price: number) {
  createProduct({
    name: `Cancel ${barcode}`,
    category_id: null,
    image_path: null,
    description: null,
    variants: [
      {
        barcode,
        size: 'M',
        color: 'Black',
        buy_price: 50,
        sell_price: price,
        min_stock: 0,
        opening_qty: 50,
      },
    ],
  });
  return (getVariantByBarcode(barcode) as { variant_id: number }).variant_id;
}

function sell(userId: number) {
  return (
    createSale({
      user_id: userId,
      customer_id: null,
      sub_total: 1000,
      discount_value: 0,
      grand_total: 1000,
      paid: 1000,
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: shirt,
          product_name: 'x',
          quantity: 1,
          unit_price: 1000,
        },
      ],
    }) as unknown as { saleId: number }
  ).saleId;
}

const cash = () => getCashSummary({ payment_method: 'store_cash' }).balance;

describe('sale cancellation approval', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerSalesIpc();
  });

  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    adminId = findUserByUsername('admin')!.id;
    admin = client(adminId);
    cashierId = createUser(
      'Cancel Cashier',
      'cancel_cashier',
      'Cashier1234',
      'cashier',
    ).id;
    openCashShift({ opening_counted_amount: 0, opened_by: cashierId });
    cashier = client(cashierId);
    shirt = variant('CANCEL-SHIRT', 1000);
  }, 30_000);

  afterAll(() => {
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  it('needs a manager for a fresh sale of the cashier', async () => {
    const saleId = sell(cashierId);
    const cancel = (extra = {}) =>
      invoke('sales:cancel', {
        sale_id: saleId,
        reason: 'العميل رجع',
        ...extra,
      });

    for (const extra of [
      {},
      { ...approval, admin_password: 'wrong' },
      { admin_username: 'cancel_cashier', admin_password: 'Cashier1234' },
    ]) {
      expect(await cancel(extra)).toMatchObject({ success: false });
    }
    expect(cash()).toBe(1000);

    expect(await cancel(approval)).toMatchObject({ success: true });
    expect(cash()).toBe(0);

    const log = getDb()
      .prepare(
        `SELECT user_id, approved_by, details FROM activity_logs
         WHERE action = 'sale_cancelled' AND entity_id = ?`,
      )
      .get(saleId) as { user_id: number; approved_by: number; details: string };
    expect(log).toMatchObject({ user_id: cashierId, approved_by: adminId });
    expect(JSON.parse(log.details).reason).toBe('العميل رجع');
  });

  it('requires a reason from everyone', async () => {
    const saleId = sell(adminId);

    for (const reason of [undefined, '', '   ']) {
      expect(
        await invoke('sales:cancel', { sale_id: saleId, reason }, admin),
      ).toMatchObject({
        success: false,
        message: expect.stringContaining('سبب إلغاء فاتورة البيع'),
      });
    }

    expect(
      await invoke('sales:cancel', { sale_id: saleId, reason: 'غلط' }, admin),
    ).toMatchObject({ success: true });
  });

  it('still blocks a cashier from cancelling another user sale', async () => {
    const saleId = sell(adminId);

    expect(
      await invoke('sales:cancel', {
        sale_id: saleId,
        reason: 'x',
        ...approval,
      }),
    ).toMatchObject({ success: false });
    expect(cash()).toBe(1000);
  });
});
