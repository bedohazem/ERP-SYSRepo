import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  initializeFinancialAccountRegistry,
  enableFinancialAccountCashLedger,
  enableFinancialAccountPayments,
} from '../../src/main/database/financial-accounts-schema';

const code = 'fa_' + 'a'.repeat(32);
const missingCode = 'fa_' + 'b'.repeat(32);
const cases = [
  { payment: false, cashier: false },
  { payment: true, cashier: false },
  { payment: false, cashier: true },
  { payment: true, cashier: true },
];

describe('financial account migration 52 replay safety', () => {
  it.each(cases)(
    'preserves data with existing columns payment=$payment cashier=$cashier',
    ({ payment, cashier }) => {
      const db = new Database(':memory:');
      try {
        db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, role TEXT, is_active INTEGER);
        CREATE TABLE cash_shifts(id INTEGER PRIMARY KEY, status TEXT, opened_by INTEGER);
        CREATE TABLE cash_movements(id INTEGER PRIMARY KEY, type TEXT, amount REAL, direction TEXT, payment_method TEXT, reference_type TEXT, created_by INTEGER, shift_id INTEGER);
        INSERT INTO users VALUES (1,'admin',1),(2,'cashier',1);
        INSERT INTO cash_shifts VALUES (10,'open',2);`);
        initializeFinancialAccountRegistry(db);
        enableFinancialAccountCashLedger(db);
        db.prepare(
          "INSERT INTO financial_accounts(code,name,kind,is_system,status,transfer_fee_json) VALUES (?, 'Visa', 'terminal',0,'pending','{}')",
        ).run(code);
        const movement = db.prepare(
          'INSERT INTO cash_movements(type,amount,direction,payment_method,reference_type,created_by,shift_id) VALUES (?,?,?,?,?,?,?)',
        );
        movement.run('deposit', 100, 'in', code, 'manual', 1, null);
        if (payment) {
          db.exec(
            'ALTER TABLE financial_accounts ADD COLUMN payment_enabled INTEGER NOT NULL DEFAULT 0 CHECK(payment_enabled IN (0,1))',
          );
          db.prepare(
            'UPDATE financial_accounts SET payment_enabled=1 WHERE code=?',
          ).run(code);
        }
        if (cashier) {
          db.exec(
            'ALTER TABLE financial_accounts ADD COLUMN cashier_enabled INTEGER NOT NULL DEFAULT 0 CHECK(cashier_enabled IN (0,1))',
          );
          db.prepare(
            'UPDATE financial_accounts SET cashier_enabled=1 WHERE code=?',
          ).run(code);
        }
        const before = db
          .prepare('SELECT * FROM cash_movements ORDER BY id')
          .all();
        const expected = {
          payment_enabled: Number(payment),
          cashier_enabled: Number(cashier),
        };
        const account = () =>
          db
            .prepare(
              'SELECT payment_enabled,cashier_enabled FROM financial_accounts WHERE code=?',
            )
            .get(code);
        // Simulate migration history rewound to before version 50 while newer schema survives.
        for (let replay = 0; replay < 2; replay++) {
          db.transaction(() => {
            initializeFinancialAccountRegistry(db);
            enableFinancialAccountCashLedger(db);
            enableFinancialAccountPayments(db);
          })();
          expect(account()).toEqual(expected);
          expect(
            db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
          ).toEqual(before);
        }
        expect(
          db.prepare('SELECT COUNT(*) AS count FROM financial_accounts').get(),
        ).toEqual({ count: 7 });
        expect(() =>
          movement.run('deposit', 1, 'in', missingCode, 'manual', 1, null),
        ).toThrow();
        expect(() =>
          movement.run('deposit', 1, 'in', code, 'manual', 2, null),
        ).toThrow();
        if (cashier) {
          expect(() =>
            movement.run('deposit', 1, 'in', code, 'manual', 2, 10),
          ).not.toThrow();
        } else {
          expect(() =>
            movement.run('deposit', 1, 'in', code, 'manual', 2, 10),
          ).toThrow();
        }
        if (payment) {
          expect(() =>
            movement.run('sale', 10, 'in', code, 'sale', 1, null),
          ).not.toThrow();
        } else {
          expect(() =>
            movement.run('sale', 10, 'in', code, 'sale', 1, null),
          ).toThrow();
        }
        expect(() =>
          db.prepare('DELETE FROM financial_accounts WHERE code=?').run(code),
        ).toThrow();
        expect(db.prepare('PRAGMA integrity_check').get()).toEqual({
          integrity_check: 'ok',
        });
      } finally {
        db.close();
      }
    },
  );
});
