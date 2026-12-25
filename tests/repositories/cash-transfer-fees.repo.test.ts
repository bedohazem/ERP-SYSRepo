import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  cancelCashMovement,
  createCashMovement,
  createCashTransfer,
  getCashSummary,
  listCashMovements,
  updateCashMovement,
} from '../../src/main/database/repositories/cash.repo';
import {
  cancelExpense,
  updateExpense,
} from '../../src/main/database/repositories/expense.repo';
import {
  createPendingFinancialAccount,
  updatePendingFinancialAccount,
} from '../../src/main/database/repositories/financial-accounts.repo';
import { savePaymentMethodSettings } from '../../src/main/database/repositories/payment-method-settings.repo';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import { getLinkedTransferFee } from '../../src/main/database/repositories/supplier-transfer-fees.repo';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';

const FROM = 'owner_vodafone';
const TO = 'owner_bank';
const onePercent = { percent: 1, fixed: 0, min: 0, max: null };

const balance = (code: string) =>
  getCashSummary({ payment_method: code }).balance;

function deposit(code: string, amount: number) {
  createCashMovement({
    type: 'deposit',
    direction: 'in',
    amount,
    payment_method: code,
    created_by: 1,
    reference_type: 'manual',
  });
}
function transfer(amount = 1000, transfer_fee?: number) {
  return createCashTransfer({
    from_account: FROM,
    to_account: TO,
    amount,
    transfer_fee,
    created_by: 1,
  });
}
function edit(id: number, changes: Record<string, unknown>) {
  return updateCashMovement({
    id,
    amount: 1000,
    actor_id: 1,
    ...changes,
  } as Parameters<typeof updateCashMovement>[0]) as unknown as {
    movement_ids: number[];
    transfer_fee: number;
  };
}

describe('fees on transfers between accounts', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    const defaults = defaultPaymentMethodSettings();
    savePaymentMethodSettings({
      ...defaults,
      owner_vodafone: { ...defaults.owner_vodafone, transfer_fee: onePercent },
    });
    deposit(FROM, 5000);
  }, 30_000);

  afterEach(() => {
    getDb()
      .prepare('DELETE FROM app_settings WHERE key = ?')
      .run(PAYMENT_METHOD_SETTINGS_KEY);
  });

  it('takes the fee from the source account and records it as an expense', () => {
    const before = getReportsSummary().summary;
    const result = transfer();
    expect(result.transfer_fee).toBe(10);
    expect(balance(FROM)).toBe(3990);
    expect(balance(TO)).toBe(1000);
    const after = getReportsSummary().summary;
    expect(after.total_expenses - before.total_expenses).toBeCloseTo(10, 2);
    expect(after.final_net_profit - before.final_net_profit).toBeCloseTo(
      -10,
      2,
    );
    const row = listCashMovements({ payment_method: FROM }).rows.find(
      (item) => item.id === result.out_id,
    );
    expect(row?.transfer_fee).toBe(10);
  });

  it('accepts a manual fee, and none at all', () => {
    transfer(1000, 3.5);
    expect(balance(FROM)).toBe(3996.5);
    expect(transfer(1000, 0).transfer_fee_expense_id).toBeNull();
    expect(balance(FROM)).toBe(2996.5);
  });

  it('rejects a transfer whose fee does not fit and leaves nothing behind', () => {
    expect(() => transfer(5000)).toThrow('رسوم التحويل أكبر من رصيد');
    expect(balance(FROM)).toBe(5000);
    expect(balance(TO)).toBe(0);
    expect(transfer(5000, 0).transfer_fee).toBe(0);
  });

  it.each([
    [undefined, 4990],
    [false, 4990],
    [true, 5000],
  ])('cancels with refund=%s', (refund_transfer_fee, expected) => {
    const { out_id } = transfer();
    cancelCashMovement({ id: out_id, actor_id: 1, refund_transfer_fee });
    expect(balance(FROM)).toBe(expected);
    expect(balance(TO)).toBe(0);
  });

  it('keeps, recalculates or replaces the fee when the transfer is edited', () => {
    const { out_id } = transfer();
    const fee = getLinkedTransferFee('transfer', out_id)!;

    const same = edit(out_id, { notes: 'ملاحظة' });
    expect(getLinkedTransferFee('transfer', same.movement_ids[0])?.id).toBe(
      fee.id,
    );
    expect(balance(FROM)).toBe(3990);

    const bigger = edit(same.movement_ids[0], { amount: 2000 });
    expect(bigger.transfer_fee).toBe(20);
    expect(balance(FROM)).toBe(2980);

    const manual = edit(bigger.movement_ids[0], {
      amount: 2000,
      transfer_fee: 5,
    });
    expect(balance(FROM)).toBe(2995);

    // حساب المصدر الجديد بدون رسوم.
    deposit('owner_cash', 3000);
    edit(manual.movement_ids[0], { amount: 2000, from_account: 'owner_cash' });
    expect(balance(FROM)).toBe(5000);
    expect(balance('owner_cash')).toBe(1000);
    expect(balance(TO)).toBe(2000);
  });

  it('protects the fee until its transfer is cancelled', () => {
    const { out_id } = transfer();
    const fee = getLinkedTransferFee('transfer', out_id)!;
    const cancelFee = () =>
      cancelExpense({ id: fee.id, actor_id: 1, can_manage_all: true });
    expect(cancelFee).toThrow('صفحة الخزنة');
    expect(() =>
      updateExpense({
        id: fee.id,
        title: 'x',
        amount: 1,
        actor_id: 1,
        can_manage_all: true,
      }),
    ).toThrow('صفحة الخزنة');
    cancelCashMovement({ id: out_id, actor_id: 1 });
    cancelFee();
    expect(balance(FROM)).toBe(5000);
  });

  it('empties a disabled custom account together with its fee', () => {
    const definition = {
      name: 'InstaPay',
      kind: 'bank' as const,
      transfer_fee: onePercent,
      payment_enabled: true,
    };
    const { code } = createPendingFinancialAccount(definition);
    deposit(code, 1010);
    updatePendingFinancialAccount(code, {
      ...definition,
      payment_enabled: false,
    });
    const { out_id } = createCashTransfer({
      from_account: code,
      to_account: TO,
      amount: 1000,
      created_by: 1,
    });
    expect(balance(code)).toBe(0);
    cancelCashMovement({ id: out_id, actor_id: 1, refund_transfer_fee: true });
    expect(balance(code)).toBe(1010);
  });
});
