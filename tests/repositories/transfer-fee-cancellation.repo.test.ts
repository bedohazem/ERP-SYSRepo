import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import { getCashSummary } from '../../src/main/database/repositories/cash.repo';
import {
  cancelExpense,
  createExpense,
  listExpensesPage,
  updateExpense,
} from '../../src/main/database/repositories/expense.repo';
import {
  cancelLiabilityPayment,
  createLiability,
  getLiabilityStatement,
  recordLiabilityPayment,
  updateLiabilityPayment,
} from '../../src/main/database/repositories/liabilities.repo';
import { savePaymentMethodSettings } from '../../src/main/database/repositories/payment-method-settings.repo';
import { createProduct } from '../../src/main/database/repositories/product.repo';
import {
  cancelPurchaseInvoice,
  cancelSupplierPaymentBatch,
  createPurchaseInvoice,
  recordSupplierPayment,
} from '../../src/main/database/repositories/purchases.repo';
import {
  cancelSupplierAdvancePayment,
  createSupplierAdvancePayment,
} from '../../src/main/database/repositories/supplier-advances.repo';
import { getLinkedTransferFee } from '../../src/main/database/repositories/supplier-transfer-fees.repo';
import { createSupplier } from '../../src/main/database/repositories/suppliers.repo';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';

const OPENING = 100_000;

function balance(account = 'owner_cash') {
  return getCashSummary({ payment_method: account }).balance;
}

function activeExpenses() {
  return (
    getDb()
      .prepare(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE cancelled_at IS NULL',
      )
      .get() as { total: number }
  ).total;
}

function expenseRow(id: number) {
  return (
    listExpensesPage({ include_cancelled: true }).rows as Array<
      Record<string, unknown>
    >
  ).find((row) => row.id === id)!;
}

function expense(amount = 1000) {
  const created = createExpense({
    title: 'إيجار',
    amount,
    payment_method: 'owner_cash',
    transfer_fee: 10,
    created_by: 1,
    can_manage_all: true,
  }) as { id: number };
  const row = getDb()
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(created.id) as { id: number; transfer_fee_expense_id: number };
  return { id: row.id, feeId: row.transfer_fee_expense_id };
}

function edit(id: number, changes: Record<string, unknown>) {
  return updateExpense({
    id,
    title: 'إيجار',
    amount: 1000,
    payment_method: 'owner_cash',
    actor_id: 1,
    can_manage_all: true,
    ...changes,
  } as Parameters<typeof updateExpense>[0]);
}

function supplier() {
  return (createSupplier({ name: 'Fee supplier' }) as { id: number }).id;
}

function purchase(supplierId: number, paid: number) {
  createProduct({
    name: 'Fee product',
    category_id: null,
    image_path: null,
    description: null,
    variants: [
      {
        barcode: 'FEE-CANCEL-1',
        size: 'M',
        color: 'Black',
        buy_price: 100,
        sell_price: 150,
        min_stock: 0,
        opening_qty: 0,
      },
    ],
  });
  const variant = getDb()
    .prepare('SELECT id FROM product_variants WHERE barcode = ?')
    .get('FEE-CANCEL-1') as { id: number };
  return createPurchaseInvoice({
    supplier_id: supplierId,
    actor_id: 1,
    paid_amount: paid,
    payment_method: 'owner_cash',
    items: [{ variant_id: variant.id, quantity: 1, unit_cost: 1000 }],
  }).purchaseId;
}

function liability(paid = 0) {
  const { liability_id: id } = createLiability({
    party_name: 'صاحب القرض',
    title: 'قرض',
    total_amount: 5000,
    paid_amount: paid,
    payment_method: 'owner_cash',
    actor_id: 1,
  });
  return { id };
}

function payments(liabilityId: number) {
  return getLiabilityStatement(liabilityId).payments as unknown as Array<{
    id: number;
    cancelled_at: string | null;
    transfer_fee: {
      id: number;
      amount: number;
      payment_method: string;
      cancelled_at: string | null;
    } | null;
  }>;
}

const flows: Array<[string, () => (refund?: boolean) => void]> = [
  [
    'expense',
    () => {
      const { id } = expense();
      return (refund) =>
        cancelExpense({
          id,
          actor_id: 1,
          can_manage_all: true,
          refund_transfer_fee: refund,
        });
    },
  ],
  [
    'supplier payment',
    () => {
      const supplierId = supplier();
      purchase(supplierId, 0);
      const { payment_batch_id } = recordSupplierPayment({
        supplier_id: supplierId,
        amount: 1000,
        payment_method: 'owner_cash',
        actor_id: 1,
      });
      return (refund) =>
        cancelSupplierPaymentBatch({
          batch_id: payment_batch_id,
          actor_id: 1,
          refund_transfer_fee: refund,
        });
    },
  ],
  [
    'supplier advance',
    () => {
      const { id } = createSupplierAdvancePayment({
        supplier_id: supplier(),
        amount: 1000,
        payment_method: 'owner_cash',
        actor_id: 1,
      });
      return (refund) =>
        cancelSupplierAdvancePayment({
          advance_id: id,
          reason: 'غلط',
          actor_id: 1,
          refund_transfer_fee: refund,
        });
    },
  ],
  [
    'purchase invoice',
    () => {
      const id = purchase(supplier(), 1000);
      return (refund) =>
        cancelPurchaseInvoice({
          purchase_id: id,
          reason: 'غلط',
          actor_id: 1,
          refund_transfer_fee: refund,
        });
    },
  ],
  [
    'liability payment',
    () => {
      const { id } = liability(1000);
      const paymentId = payments(id)[0].id;
      return (refund) =>
        cancelLiabilityPayment({
          payment_id: paymentId,
          actor_id: 1,
          refund_transfer_fee: refund,
        });
    },
  ],
];

describe('transfer fee lifecycle', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    getDb()
      .prepare(
        `INSERT INTO cash_movements
           (type, amount, direction, payment_method, reference_type)
         VALUES ('deposit', ?, 'in', 'owner_cash', 'test_seed')`,
      )
      .run(OPENING);
    const defaults = defaultPaymentMethodSettings();
    savePaymentMethodSettings({
      ...defaults,
      owner_cash: {
        ...defaults.owner_cash,
        transfer_fee: { percent: 1, fixed: 0, min: 0, max: null },
      },
    });
  }, 30_000);

  afterEach(() => {
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(PAYMENT_METHOD_SETTINGS_KEY);
  });

  describe.each(flows)('cancelling a %s', (_name, arrange) => {
    it.each([
      ['keeps the fee by default', undefined, 10],
      ['keeps the fee when it was not refunded', false, 10],
      ['returns the fee when it was refunded', true, 0],
    ])('%s', (_label, refund, feeLeft) => {
      const cancel = arrange();
      expect(balance()).toBeCloseTo(OPENING - 1010, 2);
      cancel(refund);
      expect(balance()).toBeCloseTo(OPENING - feeLeft, 2);
      expect(activeExpenses()).toBe(feeLeft);
      // إلغاء العملية مرتين مرفوض ولا يعكس الرسوم مرة ثانية.
      expect(() => cancel(true)).toThrow();
      expect(balance()).toBeCloseTo(OPENING - feeLeft, 2);
    });
  });

  it('rolls the whole cancellation back when the fee refund fails', () => {
    const { id } = expense();
    const db = getDb();
    db.exec(
      `CREATE TRIGGER fail_fee_refund BEFORE UPDATE ON expenses
       WHEN NEW.cancelled_at IS NOT NULL AND NEW.category = 'رسوم التحويل'
       BEGIN SELECT RAISE(ABORT, 'refund failed'); END;`,
    );
    try {
      expect(() =>
        cancelExpense({
          id,
          actor_id: 1,
          can_manage_all: true,
          refund_transfer_fee: true,
        }),
      ).toThrow('refund failed');
    } finally {
      db.exec('DROP TRIGGER fail_fee_refund');
    }
    expect(balance()).toBeCloseTo(OPENING - 1010, 2);
    expect(expenseRow(id).cancelled_at).toBeNull();
  });

  it('releases a kept fee for correction once its expense is cancelled', () => {
    const { id, feeId } = expense();
    const cancelFee = () =>
      cancelExpense({ id: feeId, actor_id: 1, can_manage_all: true });
    expect(expenseRow(id).transfer_fee).toBe(10);
    expect(expenseRow(feeId).fee_source).toEqual({
      kind: 'expense',
      id,
      active: true,
    });
    expect(cancelFee).toThrow('تابعة للمصروف');
    cancelExpense({ id, actor_id: 1, can_manage_all: true });
    cancelFee();
    expect(balance()).toBeCloseTo(OPENING, 2);
  });

  it('recalculates an unspecified fee when an expense changes and keeps it otherwise', () => {
    const { id, feeId } = expense();
    edit(id, { notes: 'ملاحظة' });
    expect(expenseRow(feeId).cancelled_at).toBeNull();
    edit(id, { amount: 5000 });
    expect(expenseRow(id).transfer_fee).toBe(50);
    expect(balance()).toBeCloseTo(OPENING - 5050, 2);
    edit(id, { amount: 5000, transfer_fee: 7.5 });
    expect(expenseRow(id).transfer_fee).toBe(7.5);
    edit(id, { amount: 5000, transfer_fee: 0 });
    expect(expenseRow(id).transfer_fee).toBeNull();
    expect(balance()).toBeCloseTo(OPENING - 5000, 2);
  });

  it('only allows amount corrections on a supplier fee', () => {
    const { id } = createSupplierAdvancePayment({
      supplier_id: supplier(),
      amount: 1000,
      payment_method: 'owner_cash',
      actor_id: 1,
    });
    const fee = getLinkedTransferFee('advance', id)!;
    const row = expenseRow(fee.id);
    const same = { title: row.title, category: row.category, amount: 12 };
    expect(() =>
      edit(fee.id, { ...same, payment_method: 'store_cash' }),
    ).toThrow('مرتبطة بعملية أصلية');
    expect(() => edit(fee.id, { ...same, title: 'غيره' })).toThrow(
      'مرتبطة بعملية أصلية',
    );
    expect(() => edit(fee.id, { ...same, transfer_fee: 1 })).toThrow(
      'مصروف رسوم',
    );
    edit(fee.id, same);
    expect(getLinkedTransferFee('advance', id)?.amount).toBe(12);
    expect(balance()).toBeCloseTo(OPENING - 1012, 2);
  });

  it('charges, corrects and protects liability payment fees', () => {
    const { id } = liability();
    expect(activeExpenses()).toBe(0);
    recordLiabilityPayment({
      liability_id: id,
      amount: 1000,
      payment_method: 'owner_cash',
      actor_id: 1,
    });
    const active = () => payments(id).find((row) => !row.cancelled_at)!;
    const first = active();
    expect(first.transfer_fee?.amount).toBe(10);
    expect(() =>
      cancelExpense({
        id: first.transfer_fee!.id,
        actor_id: 1,
        can_manage_all: true,
      }),
    ).toThrow('تابعة لدفعة الالتزام');

    const update = (changes: Record<string, unknown>) =>
      updateLiabilityPayment({
        payment_id: active().id,
        amount: 1000,
        payment_method: 'owner_cash',
        actor_id: 1,
        ...changes,
      } as Parameters<typeof updateLiabilityPayment>[0]);

    update({ notes: 'تصحيح ملاحظة' });
    expect(active().transfer_fee?.id).toBe(first.transfer_fee!.id);
    update({ amount: 2000 });
    expect(active().transfer_fee?.amount).toBe(20);
    expect(balance()).toBeCloseTo(OPENING - 2020, 2);
    update({ amount: 2000, transfer_fee: 0 });
    expect(active().transfer_fee).toBeNull();
    expect(balance()).toBeCloseTo(OPENING - 2000, 2);
    expect(activeExpenses()).toBe(0);
  });

  it('rejects a liability payment whose fee exceeds the account balance', () => {
    const { id } = liability();
    expect(() =>
      recordLiabilityPayment({
        liability_id: id,
        amount: 1000,
        transfer_fee: OPENING,
        payment_method: 'owner_cash',
        actor_id: 1,
      }),
    ).toThrow();
    expect(payments(id)).toHaveLength(0);
    expect(balance()).toBeCloseTo(OPENING, 2);
  });
});
