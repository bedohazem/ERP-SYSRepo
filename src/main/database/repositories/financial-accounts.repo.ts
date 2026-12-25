import { randomBytes } from 'node:crypto';
import { getDb } from '../db';
import { isCashAccountKey } from '../../../shared/cash-accounts';
import { cashierCanUsePaymentAccount } from '../../../shared/payment-method-settings';
import { getPaymentMethodSettings } from './payment-method-settings.repo';
import {
  MAX_CUSTOM_FINANCIAL_ACCOUNTS,
  isCustomFinancialAccountCode,
  normalizeFinancialAccountInput,
  normalizePendingFinancialAccounts,
  parseFinancialAccountRegistryBackup,
  type FinancialAccount,
  type FinancialAccountKind,
  type PendingFinancialAccount,
} from '../../../shared/financial-account-registry';
import { normalizeTransferFeeRule } from '../../../shared/transfer-fee-rules';

type Row = {
  id: number;
  code: string;
  name: string;
  kind: FinancialAccountKind;
  is_system: number;
  status: 'system' | 'pending';
  transfer_fee_json: string | null;
  payment_enabled: number;
  cashier_enabled: number;
};
function readRows(): Row[] {
  return getDb()
    .prepare(
      'SELECT id,code,name,kind,is_system,status,transfer_fee_json,payment_enabled,cashier_enabled FROM financial_accounts ORDER BY is_system DESC,id',
    )
    .all() as Row[];
}
export function listFinancialAccounts(): FinancialAccount[] {
  const settings = getPaymentMethodSettings();
  return readRows().map((row) => {
    const system = row.is_system === 1;
    const preference =
      system && isCashAccountKey(row.code) ? settings[row.code] : null;
    return {
      id: row.id,
      code: row.code,
      name: preference?.label || row.name,
      kind: row.kind,
      is_system: system,
      status: row.status,
      transfer_fee: system
        ? (preference?.transfer_fee ?? null)
        : normalizeTransferFeeRule(JSON.parse(row.transfer_fee_json!)),
      payment_enabled: system
        ? preference?.enabled === true
        : row.payment_enabled === 1,
      cashier_enabled: system
        ? cashierCanUsePaymentAccount(settings, row.code)
        : row.cashier_enabled === 1,
    };
  });
}
export function getFinancialAccount(code: string): FinancialAccount {
  const account = listFinancialAccounts().find((row) => row.code === code);
  if (!account) throw new Error('الحساب المالي غير موجود');
  return account;
}
function checkName(name: string, exceptCode?: string) {
  if (
    listFinancialAccounts().some(
      (row) =>
        row.code !== exceptCode &&
        row.name.normalize('NFC').toLowerCase() === name.toLowerCase(),
    )
  )
    throw new Error('اسم الحساب المالي موجود بالفعل');
}
export function createPendingFinancialAccount(
  value: unknown,
): FinancialAccount {
  const account = normalizeFinancialAccountInput(value);
  const db = getDb();
  return db.transaction(() => {
    if (
      readRows().filter((row) => row.is_system === 0).length >=
      MAX_CUSTOM_FINANCIAL_ACCOUNTS
    )
      throw new Error('تم بلوغ الحد الأقصى للحسابات الجديدة');
    checkName(account.name);
    const code = 'fa_' + randomBytes(16).toString('hex');
    db.prepare(
      "INSERT INTO financial_accounts(code,name,kind,is_system,status,transfer_fee_json,payment_enabled,cashier_enabled) VALUES(?,?,?,0,'pending',?,?,?)",
    ).run(
      code,
      account.name,
      account.kind,
      JSON.stringify(account.transfer_fee),
      account.payment_enabled === true ? 1 : 0,
      account.cashier_enabled === true ? 1 : 0,
    );
    return getFinancialAccount(code);
  })();
}
export function updatePendingFinancialAccount(
  code: unknown,
  value: unknown,
): FinancialAccount {
  if (!isCustomFinancialAccountCode(code))
    throw new Error('لا يمكن تعديل تعريف الحساب الأساسي من هنا');
  const account = normalizeFinancialAccountInput(value);
  const db = getDb();
  return db.transaction(() => {
    checkName(account.name, code);
    const old = getFinancialAccount(code);
    const result = db
      .prepare(
        "UPDATE financial_accounts SET name=?,kind=?,transfer_fee_json=?,payment_enabled=?,cashier_enabled=? WHERE code=? AND is_system=0 AND status='pending'",
      )
      .run(
        account.name,
        account.kind,
        JSON.stringify(account.transfer_fee),
        (account.payment_enabled ?? old.payment_enabled) ? 1 : 0,
        (account.cashier_enabled ?? old.cashier_enabled) ? 1 : 0,
        code,
      );
    if (result.changes !== 1)
      throw new Error('الحساب المالي غير موجود أو غير قابل للتعديل');
    return getFinancialAccount(code);
  })();
}
// ERP_FINANCE_LIFECYCLE_V23C
// Account codes are durable references, including inside historical JSON snapshots.
// Fail closed if any non-definition record refers to the account.

// ERP_FINANCE_RESTORE_GUARD_V23G
function hasFinancialAccountReferences(account: FinancialAccount): boolean {
  const db = getDb();
  const code = account.code;
  const quote = (name: string) => '"' + name.replace(/"/g, '""') + '"';
  // Include cancelled movements, held documents, and JSON references.
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all() as Array<{ name: string }>;
  for (const { name } of tables) {
    if (name === 'financial_accounts' || name === 'activity_logs') continue;
    const columns = db
      .prepare('PRAGMA table_info(' + quote(name) + ')')
      .all() as Array<{ name: string }>;
    if (columns.length) {
      const where = columns
        .map(
          (column) => 'instr(CAST(' + quote(column.name) + ' AS TEXT), ?) > 0',
        )
        .join(' OR ');
      if (
        db
          .prepare(
            'SELECT 1 FROM ' + quote(name) + ' WHERE ' + where + ' LIMIT 1',
          )
          .get(...columns.map(() => code))
      )
        return true;
    }
    // Also guard any schema-level reference by numeric id, even if a future FK cascades.
    const keys = db
      .prepare('PRAGMA foreign_key_list(' + quote(name) + ')')
      .all() as Array<{ table: string; from: string; to: string | null }>;
    for (const key of keys) {
      if (key.table !== 'financial_accounts') continue;
      if (key.to !== 'code' && key.to !== 'id' && key.to !== null) return true;
      const value = key.to === 'code' ? account.code : account.id;
      if (
        db
          .prepare(
            'SELECT 1 FROM ' +
              quote(name) +
              ' WHERE ' +
              quote(key.from) +
              ' = ? LIMIT 1',
          )
          .get(value)
      )
        return true;
    }
  }
  // Definition-only audit history must survive deletion; other logged use blocks it.
  if (
    db
      .prepare(
        `SELECT 1 FROM activity_logs WHERE instr(COALESCE(details, ''), ?) > 0
      AND NOT (COALESCE(entity, '') = 'financial_accounts' AND action IN
      ('financial_account_created','financial_account_updated','financial_account_disabled','financial_account_enabled','financial_account_deleted')) LIMIT 1`,
      )
      .get(code)
  )
    return true;

  return false;
}

export function deleteUnusedFinancialAccount(code: unknown): FinancialAccount {
  if (!isCustomFinancialAccountCode(code))
    throw new Error('لا يمكن حذف حساب مرتبط بالنظام');
  const db = getDb();
  return db.transaction(() => {
    const account = getFinancialAccount(code);
    if (account.is_system) throw new Error('لا يمكن حذف حساب مرتبط بالنظام');
    const reject = () => {
      throw new Error('الحساب له عمليات أو مراجع سابقة؛ يمكن تعطيله فقط');
    };
    if (hasFinancialAccountReferences(account)) reject();
    const removed = db
      .prepare('DELETE FROM financial_accounts WHERE code=? AND is_system=0')
      .run(code);
    if (removed.changes !== 1) throw new Error('تعذر حذف الحساب المالي');
    return account;
  })();
}
export function exportPendingFinancialAccounts(): PendingFinancialAccount[] {
  return normalizePendingFinancialAccounts(
    readRows()
      .filter((row) => row.is_system === 0)
      .map((row) => ({
        code: row.code,
        name: row.name,
        kind: row.kind,
        transfer_fee: JSON.parse(row.transfer_fee_json!),
        ...(row.payment_enabled === 1 ? { payment_enabled: true } : {}),
        ...(row.cashier_enabled === 1 ? { cashier_enabled: true } : {}),
      })),
  );
}
export function listCustomFinancialAccountCodes(): string[] {
  return readRows()
    .filter((row) => row.is_system === 0)
    .map((row) => row.code);
}
export function isRegisteredCustomFinancialAccount(
  code: unknown,
): code is string {
  return (
    isCustomFinancialAccountCode(code) &&
    !!getDb()
      .prepare('SELECT 1 FROM financial_accounts WHERE code=? AND is_system=0')
      .get(code)
  );
}
export function financialAccountInputValues(
  values: readonly string[],
): string[] {
  return [...values, ...listCustomFinancialAccountCodes()];
}
function writeRestoredDefinition(row: PendingFinancialAccount) {
  getDb()
    .prepare(
      "INSERT INTO financial_accounts(code,name,kind,is_system,status,transfer_fee_json,payment_enabled,cashier_enabled) VALUES(?,?,?,0,'pending',?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name,kind=excluded.kind,transfer_fee_json=excluded.transfer_fee_json,payment_enabled=excluded.payment_enabled,cashier_enabled=excluded.cashier_enabled WHERE financial_accounts.is_system=0",
    )
    .run(
      row.code,
      row.name,
      row.kind,
      JSON.stringify(row.transfer_fee),
      row.payment_enabled === true ? 1 : 0,
      row.cashier_enabled === true ? 1 : 0,
    );
}
export function restoreCustomAccountBalanceDefinition(
  value: unknown,
  expectedCode: string,
) {
  const row = normalizePendingFinancialAccounts([value])[0];
  if (row.code !== expectedCode)
    throw new Error('تعريف الحساب لا يطابق كود الرصيد');
  const rows = exportPendingFinancialAccounts().filter(
    (existing) => existing.code !== row.code,
  );
  normalizePendingFinancialAccounts([...rows, row]);
  writeRestoredDefinition(row);
}
export function restorePendingFinancialAccounts(value: unknown) {
  const rows = parseFinancialAccountRegistryBackup(value);
  const db = getDb();
  db.transaction(() => {
    const incoming = new Set(rows.map((row) => row.code));
    const protectedRows = exportPendingFinancialAccounts().filter(
      (row) =>
        !incoming.has(row.code) &&
        hasFinancialAccountReferences(getFinancialAccount(row.code)),
    );
    normalizePendingFinancialAccounts([...protectedRows, ...rows]);
    for (const code of listCustomFinancialAccountCodes())
      if (
        !incoming.has(code) &&
        !protectedRows.some((row) => row.code === code)
      )
        db.prepare(
          'DELETE FROM financial_accounts WHERE code=? AND is_system=0',
        ).run(code);
    for (const row of rows) writeRestoredDefinition(row);
  })();
}
