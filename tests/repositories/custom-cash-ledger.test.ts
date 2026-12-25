import { beforeEach, afterAll, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createPendingFinancialAccount,
  listFinancialAccounts,
} from '../../src/main/database/repositories/financial-accounts.repo';
import {
  createCashMovement,
  createCashTransfer,
  getCashSummary,
  resolveCashAccount,
} from '../../src/main/database/repositories/cash.repo';
import { resolveFinancialOperationShift } from '../../src/main/database/repositories/cash-shifts.repo';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';
import {
  buildSelectiveBackupPackage,
  validateSelectiveBackupPackageV1,
} from '../../src/main/database/selective-backup';
import { restoreSelectiveBackupPackage } from '../../src/main/database/selective-restore';
import { EMPTY_TRANSFER_FEE_RULE } from '../../src/shared/transfer-fee-rules';
function admin() {
  return findUserByUsername('admin')!.id;
}
function account(name = 'Bank new') {
  return createPendingFinancialAccount({
    name,
    kind: 'bank',
    transfer_fee: EMPTY_TRANSFER_FEE_RULE,
  });
}
function balance(code: string) {
  return getCashSummary({ payment_method: code }).balance;
}
function deposit(code: string, amount: number) {
  return createCashMovement({
    type: 'deposit',
    direction: 'in',
    amount,
    payment_method: code,
    created_by: admin(),
    reference_type: 'manual',
  });
}
describe('V22C registered accounts cash ledger', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30000);
  afterAll(() => closeDb());
  it('keeps independent balances, transfers, reports, and rejects unsupported accounts and postings', () => {
    const a = account(),
      b = account('Bank second');
    deposit(a.code, 100.25);
    deposit('owner_bank', 200);
    createCashTransfer({
      from_account: a.code,
      to_account: b.code,
      amount: 25.1,
      created_by: admin(),
    });
    expect(balance(a.code)).toBeCloseTo(75.15, 6);
    expect(balance(b.code)).toBeCloseTo(25.1, 6);
    expect(balance('owner_bank')).toBe(200);
    expect(() =>
      createCashTransfer({
        from_account: a.code,
        to_account: b.code,
        amount: 100,
        created_by: admin(),
      }),
    ).toThrow();
    expect(() => resolveCashAccount('fa_' + '0'.repeat(32))).toThrow();
    expect(() =>
      createCashMovement({
        type: 'sale',
        direction: 'in',
        amount: 1,
        payment_method: a.code,
        created_by: admin(),
        reference_type: 'sale',
      }),
    ).toThrow();
    const cashier = createUser(
      'Ledger Cashier',
      'ledger_cashier',
      'Cashier1234',
      'cashier',
    );
    expect(() =>
      resolveFinancialOperationShift(cashier.id, [a.code]),
    ).toThrow();
    expect(() =>
      createCashMovement({
        type: 'deposit',
        direction: 'in',
        amount: 1,
        payment_method: a.code,
        created_by: cashier.id,
        reference_type: 'manual',
      }),
    ).toThrow();
    expect(() =>
      getDb()
        .prepare('DELETE FROM financial_accounts WHERE code=?')
        .run(a.code),
    ).toThrow();
    const report = getReportsSummary({});
    const reportRow = report.cashAccounts.find(
      (row: { payment_method: string }) => row.payment_method === a.code,
    );
    expect(reportRow?.label).toBe(a.name);
    expect(reportRow?.balance).toBeCloseTo(75.15, 6);
    expect(report.cashAccountsTotalBalance).toBeCloseTo(300.25, 6);
  });
  it('restores custom balances with definitions even without store settings, and preserves funded definitions during settings restore', () => {
    const empty = buildSelectiveBackupPackage({
      sections: ['store_settings'],
      appVersion: '3.3.4',
    });
    const a = account();
    deposit(a.code, 123.45);
    const backup = buildSelectiveBackupPackage({
      sections: ['account_opening_balances'],
      appVersion: '3.3.4',
    });
    expect(() => validateSelectiveBackupPackageV1(backup)).not.toThrow();
    const row = backup.data.account_opening_balances!.accounts.find(
      (row) => row.account === a.code,
    )!;
    expect(row).toMatchObject({
      balance: 123.45,
      definition: { code: a.code, name: a.name },
    });
    const malformed = structuredClone(backup);
    delete malformed.data.account_opening_balances!.accounts.find(
      (row) => row.account === a.code,
    )!.definition;
    expect(() => validateSelectiveBackupPackageV1(malformed)).toThrow();
    resetDatabaseData();
    restoreSelectiveBackupPackage(
      backup,
      ['account_opening_balances'],
      admin(),
    );
    expect(balance(a.code)).toBeCloseTo(123.45, 6);
    expect(
      listFinancialAccounts().find((row) => row.code === a.code)?.name,
    ).toBe(a.name);
    restoreSelectiveBackupPackage(empty, ['store_settings'], admin());
    expect(balance(a.code)).toBeCloseTo(123.45, 6);
    expect(listFinancialAccounts().some((row) => row.code === a.code)).toBe(
      true,
    );
  });
});
