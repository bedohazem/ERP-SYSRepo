import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import { createActivityLog } from '../../src/main/database/repositories/activity.repo';
import {
  finishReceiptCopy,
  getReceiptPrintHistory,
  getReceiptPrintSummary,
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

describe('receipt print history reads', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);
  it('shows explicit copy numbers, failed attempts and pending reservations without inflating the successful count', () => {
    const target: ReceiptTarget = { kind: 'sale', id: 42 };
    createActivityLog({
      user_id: 1,
      action: 'sale_printed',
      entity: 'sales',
      entity_id: 42,
      details: JSON.stringify({ method: 'dialog', source: 'history' }),
    });
    const failed = reserveReceiptCopy(
      target,
      1,
      'dialog',
      'Printer A',
      'history',
    );
    finishReceiptCopy(target, failed.id, false);
    const success = reserveReceiptCopy(
      target,
      1,
      'silent',
      'Printer B',
      'sale',
    );
    finishReceiptCopy(target, success.id, true);
    reserveReceiptCopy(target, 1, 'dialog', 'Printer A', 'history');
    expect(getReceiptPrintSummary(target)).toEqual({
      kind: 'sale',
      id: 42,
      successful: 2,
      failed: 1,
      pending: 1,
      nextCopy: 4,
    });
    const history = getReceiptPrintHistory(target);
    expect(history.rows.map((r) => [r.copyNumber, r.status, r.legacy])).toEqual(
      [
        [3, 'pending', false],
        [2, 'success', false],
        [2, 'failed', false],
        [1, 'success', true],
      ],
    );
    expect(history.rows[1]).toMatchObject({
      printerName: 'Printer B',
      method: 'silent',
      source: 'sale',
      username: 'admin',
    });
    expect(getReceiptPrintSummary({ kind: 'return', id: 42 }).successful).toBe(
      0,
    );
  });
  it('paginates historical success records without restarting their numbering', () => {
    const target: ReceiptTarget = { kind: 'sale', id: 9 };
    for (let i = 0; i < 52; i++)
      createActivityLog({
        user_id: 1,
        action: 'sale_printed',
        entity: 'sales',
        entity_id: 9,
      });
    const first = getReceiptPrintHistory(target);
    expect(first.totalPages).toBe(2);
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0].copyNumber).toBe(52);
    const second = getReceiptPrintHistory(target, 2);
    expect(second.rows.map((r) => r.copyNumber)).toEqual([2, 1]);
    expect(getReceiptPrintHistory(target, 999).page).toBe(2);
  });
});

describe('shift receipt print source', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  it('preserves the actual closing and history print sources', () => {
    const target: ReceiptTarget = {
      kind: 'shift',
      id: 125,
    };

    const original = reserveReceiptCopy(
      target,
      1,
      'silent',
      'POS-80',
      'shift_close',
    );

    finishReceiptCopy(target, original.id, true);

    const reprint = reserveReceiptCopy(
      target,
      1,
      'dialog',
      'POS-80',
      'history',
    );

    finishReceiptCopy(target, reprint.id, true);

    const history = getReceiptPrintHistory(target);

    expect(history.rows.map((row) => row.source)).toEqual([
      'history',
      'shift_close',
    ]);

    expect(history.summary.successful).toBe(2);
    expect(history.summary.nextCopy).toBe(3);
  });
});
