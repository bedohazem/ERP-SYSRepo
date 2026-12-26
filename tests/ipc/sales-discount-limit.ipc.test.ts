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
import { openCashShift } from '../../src/main/database/repositories/cash-shifts.repo';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  getSalesDiscountLimit,
  saveSalesDiscountLimit,
} from '../../src/main/database/repositories/sales-discount-limit.repo';
import { getSaleExchangeState } from '../../src/main/database/repositories/sales-exchange.repo';
import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';
import { registerSalesIpc } from '../../src/main/ipc/sales.ipc';
import { registerSettingsIpc } from '../../src/main/ipc/settings.ipc';
import {
  checkDiscountLimit,
  SALES_DISCOUNT_LIMIT_KEY,
} from '../../src/shared/sales-discount-limit';

const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
const approval = {
  discount_limit_override_requested: true,
  admin_username: 'admin',
  admin_password: 'Admin1234',
};
let admin: IpcMainInvokeEvent;
let cashier: IpcMainInvokeEvent;
let adminId: number;
let shirt: number;
let jacket: number;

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

function variant(barcode: string, price: number, discountPrice?: number) {
  createProduct({
    name: `Limit ${barcode}`,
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
        discount_price: discountPrice ?? null,
        min_stock: 0,
        opening_qty: 50,
      },
    ],
  });
  return (getVariantByBarcode(barcode) as { variant_id: number }).variant_id;
}

function sale(discount: number, unitPrice = 1000, variantId = shirt) {
  const total = unitPrice - discount;
  return {
    customer_id: null,
    promotion_ids: [],
    sub_total: unitPrice,
    discount_value: discount,
    grand_total: total,
    paid: total,
    remaining_amount: 0,
    change_amount: 0,
    payment_status: 'paid',
    payment_method: 'cash',
    items: [
      {
        variant_id: variantId,
        product_name: 'x',
        quantity: 1,
        unit_price: unitPrice,
        // قيمة من الواجهة لا يُعتمد عليها في حساب الحد.
        list_unit_price: unitPrice,
      },
    ],
  };
}

const overrides = () =>
  getDb()
    .prepare(
      `SELECT approved_by, entity_id FROM activity_logs
       WHERE action = 'sale_discount_limit_overridden'`,
    )
    .all();
const salesCount = () =>
  (
    getDb().prepare('SELECT COUNT(*) AS count FROM sales').get() as {
      count: number;
    }
  ).count;

describe('cashier discount limit', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerSalesIpc();
    registerSettingsIpc();
  });

  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(SALES_DISCOUNT_LIMIT_KEY);
    adminId = findUserByUsername('admin')!.id;
    admin = client(adminId);
    const cashierId = createUser(
      'Limit Cashier',
      'limit_cashier',
      'Cashier1234',
      'cashier',
    ).id;
    openCashShift({ opening_counted_amount: 0, opened_by: cashierId });
    cashier = client(cashierId);
    shirt = variant('LIMIT-SHIRT', 1000);
    jacket = variant('LIMIT-JACKET', 1400);
  }, 30_000);

  afterAll(() => {
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(SALES_DISCOUNT_LIMIT_KEY);
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  it('allows up to the limit and needs a manager above it', async () => {
    expect(await invoke('sales:create', sale(100))).toMatchObject({
      success: true,
    });

    expect(await invoke('sales:create', sale(999))).toMatchObject({
      success: false,
      code: 'DISCOUNT_LIMIT_EXCEEDED',
      discount_limit: {
        allowed_percent: 10,
        requested_percent: 99.9,
        requested_discount: 999,
        allowed_discount: 100,
      },
    });
    await expect(
      invoke('sales:create', {
        ...sale(999),
        ...approval,
        admin_password: 'wrong',
      }),
    ).rejects.toThrow(/غير صحيحة/);
    expect(salesCount()).toBe(1);

    const approved = await invoke('sales:create', {
      ...sale(999),
      ...approval,
    });
    expect(approved).toMatchObject({ success: true, grand_total: 1 });
    expect(overrides()).toEqual([
      { approved_by: adminId, entity_id: approved.saleId },
    ]);
  });

  it('treats a lowered unit price as a discount but not the product offer', async () => {
    expect((await invoke('sales:create', sale(0, 1))).code).toBe(
      'DISCOUNT_LIMIT_EXCEEDED',
    );

    const offer = variant('LIMIT-OFFER', 1000, 600);
    expect(await invoke('sales:create', sale(60, 600, offer))).toMatchObject({
      success: true,
    });
    expect((await invoke('sales:create', sale(61, 600, offer))).success).toBe(
      false,
    );
  });

  it('does not limit the manager or a disabled setting', async () => {
    expect((await invoke('sales:create', sale(900), admin)).success).toBe(true);

    saveSalesDiscountLimit({ enabled: false, max_percent: 10 });
    expect((await invoke('sales:create', sale(900))).success).toBe(true);
    expect(overrides()).toEqual([]);
  });

  it('keeps an approved discount on edits and blocks raising it', async () => {
    const { saleId } = await invoke('sales:create', {
      ...sale(300),
      ...approval,
    });
    const edit = (discount: number, extra = {}) =>
      invoke('sales:update', {
        ...sale(discount),
        sale_id: saleId,
        reason: 'تصحيح',
        ...extra,
      });

    expect(await edit(300)).toMatchObject({ success: true });
    expect(await edit(400)).toMatchObject({
      success: false,
      code: 'DISCOUNT_LIMIT_EXCEEDED',
    });
    expect(await edit(400, approval)).toMatchObject({
      success: true,
      grand_total: 600,
    });
    expect(overrides()).toHaveLength(2);
  });

  it('limits the exchange discount on create and edit', async () => {
    const { saleId } = await invoke('sales:create', sale(0));
    const unit = getSaleExchangeState(saleId).groups[0].units[0];
    const exchange = (discount: number, extra = {}) => ({
      original_sale_id: saleId,
      payment_method: 'cash',
      discount_type: 'amount',
      discount_input: discount,
      items: [{ promotion_unit_id: unit.id, new_variant_id: jacket }],
      ...extra,
    });

    expect(await invoke('sales:exchange', exchange(200))).toMatchObject({
      success: false,
      discount_limit: { requested_percent: 50, allowed_discount: 40 },
    });
    const created = await invoke('sales:exchange', exchange(40));
    expect(created).toMatchObject({ success: true, amount_to_collect: 360 });

    const change = {
      ...exchange(200),
      exchange_id: created.exchangeId,
      edit_reason: 'خصم',
    };
    const preview = await invoke('sales:preview-exchange-update', change);
    expect(preview.proposed.cash_collection).toBe(200);
    expect((await invoke('sales:update-exchange', change)).code).toBe(
      'DISCOUNT_LIMIT_EXCEEDED',
    );
    const updated = await invoke('sales:update-exchange', {
      ...change,
      ...approval,
    });
    expect(updated).toMatchObject({ success: true, amount_to_collect: 200 });

    // تعديل السبب فقط لا يطلب موافقة على خصم سبق قبوله.
    expect(
      await invoke('sales:update-exchange', {
        ...change,
        exchange_id: updated.exchangeId,
      }),
    ).toMatchObject({ success: true });
  });

  it('lets only the manager change the limit and validates it', async () => {
    await expect(
      invoke('settings:save-sales-discount-limit', {
        enabled: false,
        max_percent: 100,
      }),
    ).rejects.toThrow();
    await expect(
      invoke(
        'settings:save-sales-discount-limit',
        { enabled: true, max_percent: 101 },
        admin,
      ),
    ).rejects.toThrow(/0 إلى 100/);

    await invoke(
      'settings:save-sales-discount-limit',
      { enabled: true, max_percent: 25 },
      admin,
    );
    expect(await invoke('settings:get-sales-discount-limit', null)).toEqual({
      enabled: true,
      max_percent: 25,
    });
    expect((await invoke('sales:create', sale(250))).success).toBe(true);

    getDb()
      .prepare('UPDATE app_settings SET value = ? WHERE key = ?')
      .run('{bad', SALES_DISCOUNT_LIMIT_KEY);
    expect(getSalesDiscountLimit()).toEqual({ enabled: true, max_percent: 10 });
  });

  it('does not reject a percentage because of rounding', () => {
    const limit = { enabled: true, max_percent: 10 };
    expect(checkDiscountLimit({ limit, base: 245, discount: 25 })).toBeNull();
    expect(
      checkDiscountLimit({ limit, base: 245, discount: 26 }),
    ).not.toBeNull();
    expect(checkDiscountLimit({ limit, base: 0, discount: 0 })).toBeNull();
  });
});
