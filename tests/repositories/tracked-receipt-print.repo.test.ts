import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import { createActivityLog } from '../../src/main/database/repositories/activity.repo';
import {
  finishReceiptCopy,
  nextReceiptCopy,
  reserveReceiptCopy,
} from '../../src/main/database/repositories/tracked-receipt-print.repo';
import type { ReceiptTarget } from '../../src/shared/tracked-receipt-print';

describe('tracked receipt print journal', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);
  it('continues historical sales and keeps document counters independent', () => {
    const sale: ReceiptTarget = { kind: 'sale', id: 42 };
    createActivityLog({
      user_id: 1,
      action: 'sale_printed',
      entity: 'sales',
      entity_id: 42,
    });
    expect(nextReceiptCopy(sale)).toBe(2);
    for (const kind of ['return', 'exchange', 'shift'] as const) {
      const target = { kind, id: 42 };
      expect(nextReceiptCopy(target)).toBe(1);
      const first = reserveReceiptCopy(
        target,
        1,
        'dialog',
        'Printer',
        'history',
      );
      expect(first.copy).toBe(1);
      finishReceiptCopy(target, first.id, true);
      expect(nextReceiptCopy(target)).toBe(2);
    }
    expect(nextReceiptCopy(sale)).toBe(2);
  });
  it('counts individual successful copies, reuses known failures and keeps unresolved copies reserved', () => {
    const target: ReceiptTarget = { kind: 'sale', id: 5 };
    for (const expected of [1, 2]) {
      const record = reserveReceiptCopy(
        target,
        1,
        'dialog',
        'Printer',
        'history',
      );
      expect(record.copy).toBe(expected);
      finishReceiptCopy(target, record.id, true);
    }
    const failed = reserveReceiptCopy(
      target,
      1,
      'dialog',
      'Printer',
      'history',
    );
    expect(failed.copy).toBe(3);
    finishReceiptCopy(target, failed.id, false);
    expect(nextReceiptCopy(target)).toBe(3);
    const pending = reserveReceiptCopy(target, 1, 'silent', 'Printer', null);
    expect(pending.copy).toBe(3);
    closeDb();
    getDb();
    expect(nextReceiptCopy(target)).toBe(4);
    const count = getDb()
      .prepare(
        "SELECT COUNT(*) AS count FROM activity_logs WHERE action = 'sale_printed' AND entity_id = 5",
      )
      .get() as { count: number };
    expect(count.count).toBe(2);
    expect(() =>
      finishReceiptCopy({ kind: 'return', id: 5 }, pending.id, true),
    ).toThrow();
  });
});
