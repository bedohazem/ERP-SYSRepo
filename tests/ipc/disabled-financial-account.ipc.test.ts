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
import {
  createCashMovement,
  createCashTransfer,
  getCashSummary,
  updateCashMovement,
} from '../../src/main/database/repositories/cash.repo';
import {
  createExpense,
  updateExpense,
} from '../../src/main/database/repositories/expense.repo';
import {
  createLiability,
  getLiabilityStatement,
  updateLiabilityPayment,
} from '../../src/main/database/repositories/liabilities.repo';
import { savePaymentMethodSettings } from '../../src/main/database/repositories/payment-method-settings.repo';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  createPurchaseInvoice,
  createPurchaseReturn,
  getPurchaseInvoice,
  recordSupplierPayment,
  updatePurchaseReturn,
  updateSupplierPaymentBatch,
} from '../../src/main/database/repositories/purchases.repo';
import {
  cancelSaleInvoice,
  createSale,
  createSaleReturn,
  getSaleReceipt,
} from '../../src/main/database/repositories/sales.repo';
import { updateSaleReturn } from '../../src/main/database/repositories/sales-corrections.repo';
import {
  createSupplierAdvancePayment,
  updateSupplierAdvancePayment,
} from '../../src/main/database/repositories/supplier-advances.repo';
import { createSupplier } from '../../src/main/database/repositories/suppliers.repo';
import { findUserByUsername } from '../../src/main/database/repositories/user.repo';
import { registerCashIpc } from '../../src/main/ipc/cash.ipc';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';

const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
let event: IpcMainInvokeEvent;
let adminId: number;
const DISABLED = 'owner_bank';
const BLOCKED = /معطل/;

async function invoke(channel: string, payload: unknown) {
  return await handlers.get(channel)!(event, payload);
}
const balance = (code: string) =>
  getCashSummary({ payment_method: code }).balance;

function disable(...codes: Array<'owner_bank' | 'store_safe'>) {
  const settings = defaultPaymentMethodSettings();
  for (const code of codes) settings[code] = { enabled: false, label: null };
  savePaymentMethodSettings(settings);
}
function seed(code: string, amount: number) {
  createCashMovement({
    type: 'deposit',
    direction: 'in',
    amount,
    payment_method: code,
    created_by: adminId,
    reference_type: 'manual',
  });
  return getDb().prepare('SELECT MAX(id) AS id FROM cash_movements').get() as {
    id: number;
  };
}
function product(quantity: number) {
  createProduct({
    name: 'Disabled account product',
    category_id: null,
    image_path: null,
    description: null,
    variants: [
      {
        barcode: 'DISABLED-1',
        size: 'M',
        color: 'Black',
        buy_price: 100,
        sell_price: 150,
        min_stock: 0,
        opening_qty: quantity,
      },
    ],
  });
  return (getVariantByBarcode('DISABLED-1') as { variant_id: number })
    .variant_id;
}

describe('disabled financial accounts', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerCashIpc();
  });
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(PAYMENT_METHOD_SETTINGS_KEY);
    adminId = findUserByUsername('admin')!.id;
    const sender = Object.assign(new EventEmitter(), {
      mainFrame: {},
      isDestroyed: () => false,
    });
    event = {
      sender,
      senderFrame: sender.mainFrame,
    } as unknown as IpcMainInvokeEvent;
    startAuthSession(event, adminId);
    seed(DISABLED, 5000);
    seed('owner_cash', 5000);
  }, 30_000);
  afterAll(() => {
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(PAYMENT_METHOD_SETTINGS_KEY);
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  it('rejects deposits and incoming transfers but lets the balance be emptied', async () => {
    disable(DISABLED);
    await expect(
      invoke('cash:create-movement', {
        type: 'deposit',
        amount: 10,
        payment_method: DISABLED,
      }),
    ).rejects.toThrow(BLOCKED);
    // الاسم القديم لنفس الحساب مرفوض أيضًا.
    await expect(
      invoke('cash:create-movement', {
        type: 'deposit',
        amount: 10,
        payment_method: 'bank',
      }),
    ).rejects.toThrow(BLOCKED);
    await expect(
      invoke('cash:transfer', {
        from_account: 'owner_cash',
        to_account: DISABLED,
        amount: 10,
      }),
    ).rejects.toThrow(BLOCKED);
    expect(balance(DISABLED)).toBe(5000);

    await invoke('cash:create-movement', {
      type: 'withdraw',
      amount: 1000,
      payment_method: DISABLED,
    });
    await invoke('cash:transfer', {
      from_account: DISABLED,
      to_account: 'owner_cash',
      amount: 4000,
    });
    expect(balance(DISABLED)).toBe(0);
    expect(balance('owner_cash')).toBe(9000);
  });

  it('keeps the safe usable when it is limited to cash operations', async () => {
    disable('store_safe');
    await invoke('cash:create-movement', {
      type: 'deposit',
      amount: 10,
      payment_method: 'store_safe',
    });
    await invoke('cash:transfer', {
      from_account: 'owner_cash',
      to_account: 'store_safe',
      amount: 5,
    });
    expect(balance('store_safe')).toBe(15);
  });

  it('corrects old cash movements in place without moving others to the account', () => {
    const old = seed(DISABLED, 100);
    const other = seed('owner_cash', 100);
    createCashTransfer({
      from_account: 'owner_cash',
      to_account: 'owner_vodafone',
      amount: 50,
      created_by: adminId,
    });
    disable(DISABLED);
    const update = (input: Record<string, unknown>) =>
      updateCashMovement({
        amount: 50,
        actor_id: adminId,
        ...input,
      } as Parameters<typeof updateCashMovement>[0]);
    expect(() => update({ id: other.id, payment_method: DISABLED })).toThrow(
      BLOCKED,
    );
    const transferId = (
      getDb()
        .prepare(
          "SELECT MIN(id) AS id FROM cash_movements WHERE type = 'transfer'",
        )
        .get() as { id: number }
    ).id;
    expect(() => update({ id: transferId, to_account: DISABLED })).toThrow(
      BLOCKED,
    );
    update({ id: old.id, payment_method: DISABLED });
    expect(balance(DISABLED)).toBe(5050);
  });

  it('keeps expense and liability edits on their account and blocks moving others in', () => {
    const create = (method: string) =>
      (
        createExpense({
          title: 'Rent',
          amount: 100,
          payment_method: method,
          created_by: adminId,
          can_manage_all: true,
        }) as { id: number }
      ).id;
    const old = create(DISABLED);
    const other = create('owner_cash');
    const { liability_id } = createLiability({
      party_name: 'Lender',
      title: 'Loan',
      total_amount: 1000,
      paid_amount: 100,
      payment_method: 'owner_cash',
      actor_id: adminId,
    });
    const payment = getLiabilityStatement(liability_id)
      .payments[0] as unknown as { id: number };
    disable(DISABLED);
    const edit = (id: number, amount: number) =>
      updateExpense({
        id,
        title: 'Rent',
        amount,
        payment_method: DISABLED,
        actor_id: adminId,
        can_manage_all: true,
      });
    expect(() => edit(other, 100)).toThrow(BLOCKED);
    edit(old, 150);
    expect(balance(DISABLED)).toBe(4850);
    expect(() =>
      updateLiabilityPayment({
        payment_id: payment.id,
        amount: 100,
        payment_method: DISABLED,
        actor_id: adminId,
      }),
    ).toThrow(BLOCKED);
  });

  it('applies the same rule to supplier payments, advances and purchase returns', () => {
    const supplierId = (createSupplier({ name: 'Supplier' }) as { id: number })
      .id;
    const variantId = product(0);
    const buy = (supplier_id: number, paid_amount: number) =>
      createPurchaseInvoice({
        supplier_id,
        actor_id: adminId,
        paid_amount,
        payment_method: 'owner_cash',
        items: [{ variant_id: variantId, quantity: 4, unit_cost: 100 }],
      }).purchaseId;
    buy(supplierId, 0);
    const paidPurchaseId = buy(
      (createSupplier({ name: 'Paid supplier' }) as { id: number }).id,
      400,
    );
    const secondSupplierId = (
      createSupplier({ name: 'Second supplier' }) as { id: number }
    ).id;
    buy(secondSupplierId, 0);
    const pay = (supplier_id: number, method: string) =>
      recordSupplierPayment({
        supplier_id,
        amount: 200,
        payment_method: method,
        actor_id: adminId,
      }).payment_batch_id;
    const oldBatch = pay(supplierId, DISABLED);
    const otherBatch = pay(secondSupplierId, 'owner_cash');
    const advance = createSupplierAdvancePayment({
      supplier_id: supplierId,
      amount: 50,
      payment_method: 'owner_cash',
      actor_id: adminId,
    });
    const item = (
      getPurchaseInvoice(paidPurchaseId) as {
        items: Array<{ id: number }>;
      }
    ).items[0];
    const items = [
      { purchase_item_id: item.id, variant_id: variantId, quantity: 1 },
    ];
    const giveBack = (method: string) =>
      createPurchaseReturn({
        purchase_id: paidPurchaseId,
        actor_id: adminId,
        refund_mode: 'cash',
        refund_payment_method: method,
        items,
      } as Parameters<typeof createPurchaseReturn>[0]) as unknown as Record<
        string,
        number
      >;
    giveBack(DISABLED);
    expect(balance(DISABLED)).toBe(4900);
    const returnId = (
      getDb().prepare('SELECT MAX(id) AS id FROM purchase_returns').get() as {
        id: number;
      }
    ).id;
    disable(DISABLED);

    expect(() => giveBack(DISABLED)).toThrow(BLOCKED);
    updatePurchaseReturn({
      return_id: returnId,
      reason: 'Correction',
      actor_id: adminId,
      refund_mode: 'cash',
      refund_payment_method: DISABLED,
      items,
    } as Parameters<typeof updatePurchaseReturn>[0]);

    const editBatch = (batch_id: number) =>
      updateSupplierPaymentBatch({
        batch_id,
        amount: 100,
        payment_method: DISABLED,
        actor_id: adminId,
      });
    expect(() => editBatch(otherBatch)).toThrow(BLOCKED);
    editBatch(oldBatch);
    expect(() =>
      updateSupplierAdvancePayment({
        advance_id: advance.id,
        amount: 50,
        payment_method: DISABLED,
        reason: 'Move',
        actor_id: adminId,
      }),
    ).toThrow(BLOCKED);
  });

  it('refuses customer refunds from the account, even as the default, but still reverses old sales', () => {
    const variantId = product(10);
    const sell = () =>
      (
        createSale({
          user_id: adminId,
          customer_id: null,
          sub_total: 300,
          discount_value: 0,
          grand_total: 300,
          paid: 300,
          change_amount: 0,
          remaining_amount: 0,
          payment_status: 'paid',
          payment_method: 'bank_transfer',
          items: [
            {
              variant_id: variantId,
              quantity: 2,
              unit_price: 150,
              total: 300,
            },
          ],
        } as unknown as Parameters<typeof createSale>[0]) as unknown as {
          saleId: number;
        }
      ).saleId;
    const saleId = sell();
    const cancelledSaleId = sell();
    const line = (
      getSaleReceipt(saleId) as unknown as { items: Array<{ id: number }> }
    ).items[0];
    const items = [
      { sale_item_id: line.id, variant_id: variantId, quantity: 1 },
    ];
    const refund = (method?: string) =>
      createSaleReturn({
        original_sale_id: saleId,
        user_id: adminId,
        refund_payment_method: method,
        items,
      }) as unknown as { returnId: number };
    const old = refund(DISABLED);
    disable(DISABLED);
    const before = balance(DISABLED);

    expect(() => refund(DISABLED)).toThrow(BLOCKED);
    expect(() => refund()).toThrow(BLOCKED);
    expect(() =>
      cancelSaleInvoice({
        sale_id: cancelledSaleId,
        actor_id: adminId,
        refund_payment_method: DISABLED,
      }),
    ).toThrow(BLOCKED);
    updateSaleReturn({
      return_id: old.returnId,
      actor_id: adminId,
      edit_reason: 'Correction',
      refund_payment_method: DISABLED,
      items,
    } as Parameters<typeof updateSaleReturn>[0]);
    expect(balance(DISABLED)).toBe(before);
    // إلغاء بيعة قديمة يعكس حسابها الأصلي.
    cancelSaleInvoice({ sale_id: cancelledSaleId, actor_id: adminId });
    expect(balance(DISABLED)).toBe(before - 300);
  });
});
