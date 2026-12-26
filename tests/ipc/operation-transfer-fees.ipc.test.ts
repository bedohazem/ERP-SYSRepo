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
  getCashSummary,
} from '../../src/main/database/repositories/cash.repo';
import {
  closeCashShift,
  listCashShiftVariances,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';
import { getCustomerRefundFee } from '../../src/main/database/repositories/customer-refund-fees.repo';
import {
  cancelExpense,
  listExpensesPage,
} from '../../src/main/database/repositories/expense.repo';
import { createPendingFinancialAccount } from '../../src/main/database/repositories/financial-accounts.repo';
import { savePaymentMethodSettings } from '../../src/main/database/repositories/payment-method-settings.repo';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import {
  createSale,
  getSaleReceipt,
  getSaleReturnHistory,
  listSaleReturns,
} from '../../src/main/database/repositories/sales.repo';
import {
  getSaleExchangeState,
  listSaleExchanges,
} from '../../src/main/database/repositories/sales-exchange.repo';
import { getSaleCurrentState } from '../../src/main/database/repositories/sales-current-state.repo';
import { getLinkedTransferFee } from '../../src/main/database/repositories/supplier-transfer-fees.repo';
import { createCustomer } from '../../src/main/database/repositories/customers.repo';
import { createSupplier } from '../../src/main/database/repositories/suppliers.repo';
import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';
import { registerCashIpc } from '../../src/main/ipc/cash.ipc';
import { registerCustomersIpc } from '../../src/main/ipc/customers.ipc';
import { registerPurchasesIpc } from '../../src/main/ipc/purchases.ipc';
import { registerSalesIpc } from '../../src/main/ipc/sales.ipc';
import { registerSuppliersIpc } from '../../src/main/ipc/suppliers.ipc';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';

const OPENING = 10_000;
const PASSWORD = 'Admin1234';

const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
let admin: IpcMainInvokeEvent;
let adminId: number;
let cheap: number;
let expensive: number;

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

async function invoke(channel: string, payload: unknown, as = admin) {
  const result = (await handlers.get(channel)!(as, payload)) as any;
  if (result?.success === false) throw new Error(result.message);
  return result;
}

const balance = (code: string) =>
  getCashSummary({ payment_method: code }).balance;

const expenses = () => getReportsSummary().summary.total_expenses;

function variant(barcode: string, price: number) {
  createProduct({
    name: `Fees ${barcode}`,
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

function sell(
  payments: Array<{ payment_method: string; amount: number }>,
  { quantity = 2, userId = adminId } = {},
) {
  const total = quantity * 500;
  const paid = payments.reduce((sum, row) => sum + row.amount, 0);
  return (
    createSale({
      user_id: userId,
      customer_id: null,
      sub_total: total,
      discount_value: 0,
      grand_total: total,
      paid,
      change_amount: 0,
      remaining_amount: total - paid,
      payment_status: 'paid',
      payment_method:
        payments.length > 1 ? 'split' : payments[0].payment_method,
      payments,
      items: [{ variant_id: expensive, quantity, unit_price: 500, total }],
    } as unknown as Parameters<typeof createSale>[0]) as unknown as {
      saleId: number;
    }
  ).saleId;
}

function returnInput(saleId: number, quantity: number) {
  const line = (
    getSaleReceipt(saleId) as unknown as { items: Array<{ id: number }> }
  ).items[0];
  return {
    items: [{ sale_item_id: line.id, variant_id: expensive, quantity }],
  };
}

const vodafone = (amount: number) => [
  { payment_method: 'owner_vodafone', amount },
];

describe('transfer fees on corrections and customer refunds', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerCashIpc();
    registerSalesIpc();
    registerPurchasesIpc();
    registerSuppliersIpc();
    registerCustomersIpc();
  });

  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    adminId = findUserByUsername('admin')!.id;
    admin = client(adminId);

    const defaults = defaultPaymentMethodSettings();
    const percent = (value: number) => ({
      percent: value,
      fixed: 0,
      min: 0,
      max: null,
    });
    savePaymentMethodSettings({
      ...defaults,
      owner_vodafone: { ...defaults.owner_vodafone, transfer_fee: percent(1) },
      owner_bank: { ...defaults.owner_bank, transfer_fee: percent(2) },
    });

    for (const payment_method of ['owner_vodafone', 'owner_bank']) {
      createCashMovement({
        type: 'deposit',
        direction: 'in',
        amount: OPENING,
        payment_method,
        created_by: adminId,
        reference_type: 'manual',
      });
    }

    cheap = variant('FEE-CHEAP', 300);
    expensive = variant('FEE-EXPENSIVE', 500);
  }, 30_000);

  afterAll(() => {
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(PAYMENT_METHOD_SETTINGS_KEY);
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  describe('supplier corrections', () => {
    const supplierId = () =>
      (createSupplier({ name: 'مورد رسوم' }) as { id: number }).id;

    const purchaseInput = (supplier: number, paid: number, method: string) => ({
      supplier_id: supplier,
      paid_amount: paid,
      payment_method: method,
      items: [{ variant_id: cheap, quantity: 10, unit_cost: 100 }],
    });

    it('moves a purchase invoice fee with its payment', async () => {
      const supplier = supplierId();
      const { purchaseId } = await invoke(
        'purchases:create',
        purchaseInput(supplier, 1000, 'owner_vodafone'),
      );
      expect(balance('owner_vodafone')).toBe(OPENING - 1010);
      const first = getLinkedTransferFee('purchase', purchaseId)!;

      const edit = (paid: number, method: string, fee?: number) =>
        invoke('purchases:update', {
          ...purchaseInput(supplier, paid, method),
          purchase_id: purchaseId,
          reason: 'تصحيح',
          admin_password: PASSWORD,
          transfer_fee: fee,
        });

      // نفس الدفعة: نفس مصروف الرسوم.
      await edit(1000, 'owner_vodafone');
      expect(getLinkedTransferFee('purchase', purchaseId)?.id).toBe(first.id);

      // المبلغ والحساب اتغيروا: الرسوم اتحسبت على الحساب الجديد.
      await edit(500, 'owner_bank');
      expect(balance('owner_vodafone')).toBe(OPENING);
      expect(balance('owner_bank')).toBe(OPENING - 510);
      expect(expenses()).toBe(10);

      // قيمة يدوية.
      await edit(500, 'owner_bank', 3.5);
      expect(balance('owner_bank')).toBe(OPENING - 503.5);

      // بقت آجل: مفيش تحويل فمفيش رسوم.
      await edit(0, 'owner_bank');
      expect(balance('owner_bank')).toBe(OPENING);
      expect(expenses()).toBe(0);
      expect(getLinkedTransferFee('purchase', purchaseId)).toBeUndefined();
    });

    it('recalculates supplier payment fees when the payment changes', async () => {
      const supplier = supplierId();
      await invoke(
        'purchases:create',
        purchaseInput(supplier, 0, 'owner_vodafone'),
      );
      const payment = await invoke('suppliers:record-payment', {
        supplier_id: supplier,
        amount: 1000,
        payment_method: 'owner_vodafone',
      });
      const updated = await invoke('suppliers:update-payment', {
        batch_id: payment.payment_batch_id,
        amount: 600,
        payment_method: 'owner_bank',
        reason: 'حساب غلط',
        admin_password: PASSWORD,
      });
      expect(updated).toMatchObject({
        old_transfer_fee: 10,
        new_transfer_fee: 12,
      });
      expect(balance('owner_vodafone')).toBe(OPENING);
      expect(balance('owner_bank')).toBe(OPENING - 612);
      expect(expenses()).toBe(12);
    });

    it('corrects the fee of unused and partly used advances', async () => {
      const supplier = supplierId();
      const advance = await invoke('suppliers:create-advance', {
        supplier_id: supplier,
        amount: 1000,
        payment_method: 'owner_vodafone',
      });
      const moved = await invoke('suppliers:update-advance', {
        advance_id: advance.id,
        amount: 1000,
        payment_method: 'owner_bank',
        reason: 'حساب غلط',
      });
      expect(balance('owner_vodafone')).toBe(OPENING);
      expect(balance('owner_bank')).toBe(OPENING - 1020);

      // استخدام جزء من المقدم ثم تصحيحه على نفس الصف.
      await invoke('purchases:create', {
        ...purchaseInput(supplier, 0, 'owner_bank'),
        items: [{ variant_id: cheap, quantity: 4, unit_cost: 100 }],
      });
      await invoke('suppliers:update-advance', {
        advance_id: moved.advance_id,
        amount: 800,
        payment_method: 'owner_bank',
        reason: 'مبلغ غلط',
      });
      expect(balance('owner_bank')).toBe(OPENING - 816);

      // تصحيح الرسوم وحدها بدون تغيير المبلغ.
      await invoke('suppliers:update-advance', {
        advance_id: moved.advance_id,
        amount: 800,
        payment_method: 'owner_bank',
        transfer_fee: 5,
        reason: 'رسوم غلط',
      });
      expect(balance('owner_bank')).toBe(OPENING - 805);
      expect(expenses()).toBe(5);
    });
  });

  describe('customer refunds', () => {
    it('charges a return refund as an expense and asks before reversing it', async () => {
      const refund = async () => {
        const saleId = sell(vodafone(1000));
        const { returnId, transfer_fee } = await invoke('sales:return', {
          original_sale_id: saleId,
          refund_payment_method: 'owner_vodafone',
          ...returnInput(saleId, 1),
        });
        expect(transfer_fee).toBe(5);
        return returnId as number;
      };

      const kept = await refund();
      // بيع 1000 ورد 500 ورسوم 5.
      expect(balance('owner_vodafone')).toBe(OPENING + 495);
      expect(expenses()).toBe(5);
      expect(
        listSaleReturns({}).rows.find((row: { id: number }) => row.id === kept)
          .transfer_fee,
      ).toMatchObject({ amount: 5 });

      await invoke('sales:cancel-return', { return_id: kept, reason: 'x' });
      expect(expenses()).toBe(5);

      const mistake = await refund();
      expect(expenses()).toBe(10);
      await invoke('sales:cancel-return', {
        return_id: mistake,
        reason: 'x',
        refund_transfer_fee: true,
      });
      expect(expenses()).toBe(5);
      expect(getCustomerRefundFee('sale_return', mistake)).toBeNull();
    });

    it('keeps cash refunds free and lets the user skip the fee', async () => {
      const saleId = sell(vodafone(1000));
      await invoke('sales:return', {
        original_sale_id: saleId,
        refund_payment_method: 'owner_vodafone',
        transfer_fee: 0,
        ...returnInput(saleId, 1),
      });
      expect(expenses()).toBe(0);
      expect(balance('owner_vodafone')).toBe(OPENING + 500);
    });

    it('rolls the return back when the account cannot cover the fee', async () => {
      const saleId = sell(vodafone(1000));
      createCashMovement({
        type: 'withdraw',
        direction: 'out',
        amount: OPENING + 500,
        payment_method: 'owner_vodafone',
        created_by: adminId,
        reference_type: 'manual',
      });
      await expect(
        invoke('sales:return', {
          original_sale_id: saleId,
          refund_payment_method: 'owner_vodafone',
          ...returnInput(saleId, 1),
        }),
      ).rejects.toThrow(/غير كاف/);
      expect(balance('owner_vodafone')).toBe(500);
      expect(listSaleReturns({}).total).toBe(0);
    });

    it('corrects the fee when a return is edited, and previews it', async () => {
      const saleId = sell(vodafone(1000));
      const { returnId } = await invoke('sales:return', {
        original_sale_id: saleId,
        refund_payment_method: 'owner_vodafone',
        ...returnInput(saleId, 1),
      });
      const originalFee = getCustomerRefundFee('sale_return', returnId)!;
      expect(getSaleReturnHistory(saleId)[0].transfer_fee).toEqual(originalFee);

      const same = await invoke('sales:update-return', {
        return_id: returnId,
        edit_reason: 'السبب بس',
        refund_payment_method: 'owner_vodafone',
        ...returnInput(saleId, 1),
      });
      expect(getCustomerRefundFee('sale_return', same.returnId)?.id).toBe(
        originalFee.id,
      );

      const change = {
        return_id: same.returnId,
        edit_reason: 'كمية وحساب',
        refund_payment_method: 'owner_bank',
        ...returnInput(saleId, 2),
      };
      const preview = await invoke('sales:preview-return-update', change);
      expect(preview.previous.transfer_fee).toBe(5);
      expect(preview.proposed).toMatchObject({
        cash_refund: 1000,
        transfer_fee: 20,
      });
      expect(expenses()).toBe(5);

      const updated = await invoke('sales:update-return', change);
      expect(updated.transfer_fee).toBe(20);
      expect(balance('owner_vodafone')).toBe(OPENING + 1000);
      expect(balance('owner_bank')).toBe(OPENING - 1020);
      expect(expenses()).toBe(20);
    });

    it('charges exchange refunds and follows edits and cancellation', async () => {
      const saleId = sell(vodafone(1000));
      const unit = getSaleExchangeState(saleId).groups[0].units[0];
      const items = [{ promotion_unit_id: unit.id, new_variant_id: cheap }];
      const exchange = await invoke('sales:exchange', {
        original_sale_id: saleId,
        payment_method: 'owner_vodafone',
        items,
      });
      expect(exchange).toMatchObject({
        amount_to_refund: 200,
        transfer_fee: 2,
      });
      expect(
        listSaleExchanges({}).rows.find(
          (row: { id: number }) => row.id === exchange.exchangeId,
        ).transfer_fee,
      ).toMatchObject({ amount: 2 });
      expect(
        getSaleCurrentState(saleId).exchanges[0].transfer_fee,
      ).toMatchObject({ amount: 2 });

      const edited = await invoke('sales:update-exchange', {
        exchange_id: exchange.exchangeId,
        edit_reason: 'حساب غلط',
        payment_method: 'owner_bank',
        items,
      });
      expect(balance('owner_vodafone')).toBe(OPENING + 1000);
      expect(balance('owner_bank')).toBe(OPENING - 204);

      await invoke('sales:cancel-exchange', {
        exchange_id: edited.exchangeId,
        reason: 'x',
        refund_transfer_fee: true,
      });
      expect(balance('owner_bank')).toBe(OPENING);
      expect(expenses()).toBe(0);
    });

    it('charges each refunded account of a cancelled sale only when asked', async () => {
      const saleId = sell([
        { payment_method: 'owner_vodafone', amount: 400 },
        { payment_method: 'owner_bank', amount: 600 },
      ]);
      const result = await invoke('sales:cancel', {
        sale_id: saleId,
        reason: 'رجع البضاعة',
        charge_transfer_fee: true,
      });
      expect(result.transfer_fee).toBe(16);
      expect(balance('owner_vodafone')).toBe(OPENING - 4);
      expect(balance('owner_bank')).toBe(OPENING - 12);

      // بعد إلغاء الفاتورة تصحيح الرسوم يتم من المصروفات.
      const fee = (
        listExpensesPage({}).rows as Array<{
          id: number;
          fee_source: { kind: string } | null;
        }>
      )[0];
      expect(fee.fee_source?.kind).toBe('refund');
      cancelExpense({ id: fee.id, actor_id: adminId, can_manage_all: true });

      const mistaken = sell(vodafone(1000));
      const before = expenses();
      await invoke('sales:cancel', { sale_id: mistaken, reason: 'غلط' });
      expect(expenses()).toBe(before);
    });

    it('lets a cashier record or skip the fee but not raise it', async () => {
      const cashierId = createUser(
        'Fee Cashier',
        'fee_cashier',
        'Cashier1234',
        'cashier',
      ).id;
      openCashShift({ opening_counted_amount: 0, opened_by: cashierId });
      const cashier = client(cashierId);
      const saleId = sell(vodafone(1000), { userId: cashierId });
      const refund = (transfer_fee?: number) =>
        invoke(
          'sales:return',
          {
            original_sale_id: saleId,
            refund_payment_method: 'owner_vodafone',
            transfer_fee,
            ...returnInput(saleId, 1),
          },
          cashier,
        );

      await expect(refund(50)).rejects.toThrow(/لمدير النظام فقط/);
      const { returnId } = await refund();
      expect(getCustomerRefundFee('sale_return', returnId)?.amount).toBe(5);

      await invoke(
        'sales:cancel-return',
        { return_id: returnId, reason: 'غلط', refund_transfer_fee: true },
        cashier,
      );
      expect(expenses()).toBe(0);
      expect((await refund(0)).transfer_fee).toBe(0);
    });
  });

  describe('money given back when an operation is cancelled', () => {
    /** يلغي نفس العملية مرة بدون رسوم ومرة برسوم على فودافون. */
    async function cancelBothWays(
      channel: string,
      createInput: () => Promise<Record<string, unknown>>,
      fee: number,
    ) {
      const mistaken = await invoke(channel, await createInput());
      expect(mistaken.transfer_fee).toBe(0);
      expect(expenses()).toBe(0);

      const input = await createInput();
      const before = balance('owner_vodafone');
      const paid = await invoke(channel, {
        ...input,
        charge_transfer_fee: true,
      });
      expect(paid.transfer_fee).toBe(fee);
      expect(expenses()).toBe(fee);
      expect(before - balance('owner_vodafone')).toBe(fee * 100 + fee);

      const row = (
        listExpensesPage({}).rows as Array<{
          id: number;
          title: string;
          fee_source: { kind: string } | null;
        }>
      )[0];
      expect(row.fee_source?.kind).toBe('refund');
      cancelExpense({ id: row.id, actor_id: adminId, can_manage_all: true });
      expect(expenses()).toBe(0);
      return row.title;
    }

    it('covers a customer debt payment', async () => {
      const customerId = Number(
        (createCustomer({ name: 'عميل رسوم' }) as { id: number }).id,
      );
      createSale({
        user_id: adminId,
        customer_id: customerId,
        sub_total: 1000,
        discount_value: 0,
        grand_total: 1000,
        paid: 0,
        change_amount: 0,
        remaining_amount: 1000,
        payment_status: 'unpaid',
        payment_method: 'owner_vodafone',
        payments: [],
        items: [
          {
            variant_id: expensive,
            quantity: 2,
            unit_price: 500,
            total: 1000,
          },
        ],
      } as unknown as Parameters<typeof createSale>[0]);

      const title = await cancelBothWays(
        'customers:cancel-payment',
        async () => ({
          batch_id: (
            await invoke('customers:record-payment', {
              customer_id: customerId,
              amount: 400,
              payment_method: 'owner_vodafone',
            })
          ).payment_batch_id,
          reason: 'x',
        }),
        4,
      );
      expect(title).toContain('عن إلغاء دفعة عميل #');
    });

    it('covers the difference collected by an exchange', async () => {
      const dearer = variant('FEE-DEARER', 800);
      const title = await cancelBothWays(
        'sales:cancel-exchange',
        async () => {
          const saleId = sell(vodafone(1000));
          const unit = getSaleExchangeState(saleId).groups[0].units[0];
          const exchange = await invoke('sales:exchange', {
            original_sale_id: saleId,
            payment_method: 'owner_vodafone',
            items: [{ promotion_unit_id: unit.id, new_variant_id: dearer }],
          });
          return { exchange_id: exchange.exchangeId, reason: 'x' };
        },
        3,
      );
      expect(title).toContain('عن إلغاء استبدال EXC-');
    });

    it('covers the refund received for a purchase return', async () => {
      const supplier = (
        createSupplier({ name: 'مورد مرتجع' }) as { id: number }
      ).id;
      const { purchaseId } = await invoke('purchases:create', {
        supplier_id: supplier,
        paid_amount: 1000,
        payment_method: 'owner_bank',
        transfer_fee: 0,
        items: [{ variant_id: cheap, quantity: 10, unit_cost: 100 }],
      });
      const title = await cancelBothWays(
        'purchases:returns:cancel',
        async () => ({
          return_id: (
            await invoke('purchases:returns:create', {
              purchase_id: purchaseId,
              refund_mode: 'cash',
              refund_payment_method: 'owner_vodafone',
              items: [{ variant_id: cheap, quantity: 2 }],
            })
          ).return_id,
          reason: 'x',
          admin_password: PASSWORD,
        }),
        2,
      );
      expect(title).toContain('إلغاء مرتجع شراء #');
    });
  });

  it('reverses a rejected shift variance into a custom account', async () => {
    const custom = createPendingFinancialAccount({
      name: 'انستا المحل',
      kind: 'wallet',
      transfer_fee: { percent: 0, fixed: 0, min: 0, max: null },
      payment_enabled: true,
    });
    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 1000,
      payment_method: custom.code,
      created_by: adminId,
      reference_type: 'manual',
    });
    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: adminId,
    });
    createCashMovement({
      type: 'sale',
      direction: 'in',
      amount: 1000,
      payment_method: 'store_cash',
      created_by: adminId,
      shift_id: shift.id,
    });
    closeCashShift({
      shift_id: shift.id,
      closing_counted_amount: 900,
      left_for_next_shift: 0,
      closed_by: adminId,
    });
    const variance = listCashShiftVariances({ status: 'pending' }).rows[0];

    await invoke('cash-shifts:resolve-variance', {
      variance_id: variance.id,
      resolution_type: 'rejected',
      resolution_notes: 'الفرق كان في حساب انستا',
      reversal_account: custom.code,
      admin_password: PASSWORD,
    });
    expect(balance(custom.code)).toBe(1100);
  });
});
