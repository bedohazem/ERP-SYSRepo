import type Database from 'better-sqlite3';
import {
  CASH_ACCOUNT_LABELS,
  type CashAccountKey,
} from '../../shared/cash-accounts';
import type { FinancialAccountKind } from '../../shared/financial-account-registry';

// V22B deliberately reserves the namespace until the ledger integration is ready.
export function initializeFinancialAccountRegistry(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS financial_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('cash','safe','bank','wallet','terminal','other')),
      is_system INTEGER NOT NULL CHECK (is_system IN (0,1)),
      status TEXT NOT NULL CHECK (status IN ('system','pending')),
      transfer_fee_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((is_system=1 AND status='system' AND transfer_fee_json IS NULL) OR
             (is_system=0 AND status='pending' AND transfer_fee_json IS NOT NULL AND length(code)=35 AND substr(code,1,3)='fa_'))
    );
    CREATE TRIGGER IF NOT EXISTS financial_accounts_pending_cash_insert
    BEFORE INSERT ON cash_movements
    WHEN lower(substr(trim(COALESCE(NEW.payment_method,'')),1,3))='fa_'
    BEGIN SELECT RAISE(ABORT,'Financial account is not enabled for the ledger'); END;
    CREATE TRIGGER IF NOT EXISTS financial_accounts_pending_cash_update
    BEFORE UPDATE OF payment_method ON cash_movements
    WHEN lower(substr(trim(COALESCE(NEW.payment_method,'')),1,3))='fa_'
    BEGIN SELECT RAISE(ABORT,'Financial account is not enabled for the ledger'); END;
  `);
  const kinds: Record<CashAccountKey, FinancialAccountKind> = {
    store_cash: 'cash',
    store_safe: 'safe',
    owner_cash: 'cash',
    owner_bank: 'bank',
    owner_vodafone: 'wallet',
    fawry_machine: 'terminal',
  };
  const insert = db.prepare(
    "INSERT INTO financial_accounts(code,name,kind,is_system,status) VALUES(?,?,?,1,'system') ON CONFLICT(code) DO NOTHING",
  );
  for (const [code, kind] of Object.entries(kinds))
    insert.run(code, CASH_ACCOUNT_LABELS[code as CashAccountKey], kind);
}

// ERP_FINANCIAL_ACCOUNTS_LEDGER_V22C
// Keep the original migration 50 intact; upgrade the guards only in migration 51.
export function enableFinancialAccountCashLedger(db: Database.Database) {
  const allowed =
    "((NEW.type IN ('deposit','withdraw') AND NEW.reference_type IN ('manual','manual_update_reverse','manual_cancel_reverse')) OR (NEW.type='transfer' AND NEW.reference_type IN ('cash_transfer','cash_transfer_update_reverse','cash_transfer_cancel_reverse')) OR (NEW.type='opening_balance' AND NEW.reference_type='selective_opening_balance'))";
  const guard =
    "lower(substr(trim(COALESCE(NEW.payment_method,'')),1,3))='fa_' AND (NOT EXISTS (SELECT 1 FROM financial_accounts WHERE code=NEW.payment_method AND is_system=0) OR COALESCE(" +
    allowed +
    ",0)=0 OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.created_by AND role='admin' AND is_active=1))";
  db.exec(
    'DROP TRIGGER IF EXISTS financial_accounts_pending_cash_insert;' +
      'DROP TRIGGER IF EXISTS financial_accounts_pending_cash_update;' +
      'CREATE TRIGGER financial_accounts_pending_cash_insert BEFORE INSERT ON cash_movements WHEN ' +
      guard +
      " BEGIN SELECT RAISE(ABORT,'Financial account is restricted to administrative cash movements'); END;" +
      'CREATE TRIGGER financial_accounts_pending_cash_update BEFORE UPDATE OF payment_method,type,reference_type ON cash_movements WHEN ' +
      guard +
      " BEGIN SELECT RAISE(ABORT,'Financial account is restricted to administrative cash movements'); END;" +
      "CREATE TRIGGER IF NOT EXISTS financial_accounts_preserve_history BEFORE DELETE ON financial_accounts WHEN OLD.is_system=0 AND EXISTS (SELECT 1 FROM cash_movements WHERE payment_method=OLD.code) BEGIN SELECT RAISE(ABORT,'Financial account has cash history'); END;" +
      "CREATE TRIGGER IF NOT EXISTS financial_accounts_preserve_code BEFORE UPDATE OF code ON financial_accounts WHEN OLD.code<>NEW.code BEGIN SELECT RAISE(ABORT,'Financial account code is immutable'); END;",
  );
}

// ERP_PAYMENT_CATALOG_V22D — keep migrations 50/51 unchanged.
export function enableFinancialAccountPayments(db: Database.Database) {
  // Restored databases can retain newer columns with an older migration history.
  // Add only missing columns; never reset existing flags or rebuild the ledger.
  const columns = new Set(
    (
      db.prepare('PRAGMA table_info(financial_accounts)').all() as Array<{
        name: string;
      }>
    ).map((column) => column.name),
  );
  if (!columns.has('payment_enabled')) {
    db.exec(
      'ALTER TABLE financial_accounts ADD COLUMN payment_enabled INTEGER NOT NULL DEFAULT 0 CHECK(payment_enabled IN (0,1))',
    );
  }
  if (!columns.has('cashier_enabled')) {
    db.exec(
      'ALTER TABLE financial_accounts ADD COLUMN cashier_enabled INTEGER NOT NULL DEFAULT 0 CHECK(cashier_enabled IN (0,1))',
    );
  }
  installAccountCashTriggers(db);
}

// Migration 55: money can leave a disabled account, and so can its transfer fee.
export function allowTransferFeesOnDisabledAccounts(db: Database.Database) {
  installAccountCashTriggers(
    db,
    " OR (NEW.type='expense' AND NEW.reference_type='expense' AND EXISTS(SELECT 1 FROM expenses fee WHERE fee.id=NEW.reference_id AND fee.category='رسوم التحويل'))",
  );
}

function installAccountCashTriggers(db: Database.Database, extraRule = '') {
  const ledger =
    "((NEW.type IN ('deposit','withdraw') AND NEW.reference_type IN ('manual','manual_update_reverse','manual_cancel_reverse')) OR (NEW.type='transfer' AND NEW.reference_type IN ('cash_transfer','cash_transfer_update_reverse','cash_transfer_cancel_reverse')) OR (NEW.type='opening_balance' AND NEW.reference_type='selective_opening_balance'))";
  const operational =
    "(NEW.type IN ('sale','sale_return','sale_exchange','purchase_return','customer_payment','supplier_payment','liability_payment','expense','shift_adjustment') AND (fa.payment_enabled=1 OR EXISTS(SELECT 1 FROM cash_movements old WHERE old.payment_method=NEW.payment_method AND old.type IN ('sale','sale_return','sale_exchange','purchase_return','customer_payment','supplier_payment','liability_payment','expense','shift_adjustment'))))";
  const allowed =
    "EXISTS(SELECT 1 FROM financial_accounts fa JOIN users u ON u.id=NEW.created_by AND u.is_active=1 WHERE fa.code=NEW.payment_method AND fa.is_system=0 AND (u.role='admin' OR (u.role='cashier' AND fa.cashier_enabled=1 AND EXISTS(SELECT 1 FROM cash_shifts sh WHERE sh.id=NEW.shift_id AND sh.status='open' AND sh.opened_by=u.id))) AND (" +
    ledger +
    ' OR ' +
    operational +
    extraRule +
    '))';
  const guard =
    "lower(substr(trim(COALESCE(NEW.payment_method,'')),1,3))='fa_' AND NOT " +
    allowed;
  db.exec(
    'DROP TRIGGER IF EXISTS financial_accounts_pending_cash_insert; DROP TRIGGER IF EXISTS financial_accounts_pending_cash_update;' +
      'CREATE TRIGGER financial_accounts_pending_cash_insert BEFORE INSERT ON cash_movements WHEN ' +
      guard +
      " BEGIN SELECT RAISE(ABORT,'Financial account payment or access is not allowed'); END;" +
      'CREATE TRIGGER financial_accounts_pending_cash_update BEFORE UPDATE OF payment_method,type,reference_type ON cash_movements WHEN ' +
      guard +
      " BEGIN SELECT RAISE(ABORT,'Financial account payment or access is not allowed'); END;",
  );
}
