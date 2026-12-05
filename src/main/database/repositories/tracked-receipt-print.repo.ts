import { getDb } from '../db';
import { createActivityLog } from './activity.repo';
import type {
  ReceiptKind,
  ReceiptTarget,
} from '../../../shared/tracked-receipt-print';

const definitions: Record<ReceiptKind, { entity: string; action: string }> = {
  sale: { entity: 'sales', action: 'sale_printed' },
  return: { entity: 'sale_returns', action: 'sale_return_printed' },
  exchange: { entity: 'sale_exchanges', action: 'sale_exchange_printed' },
  shift: { entity: 'cash_shifts', action: 'shift_close_receipt_printed' },
};
const PENDING = 'receipt_print_pending';
const FAILED = 'receipt_print_failed';

export function nextReceiptCopy(target: ReceiptTarget): number {
  const { entity, action } = definitions[target.kind];
  // Existing sale_printed records continue the old counter. An unresolved
  // reservation is never reused: the process may have crashed after dispatch.
  const row = getDb()
    .prepare(
      `
    SELECT COUNT(*) AS count FROM activity_logs
    WHERE entity = ? AND entity_id = ? AND action IN (?, ?)
  `,
    )
    .get(entity, target.id, action, PENDING) as { count: number };
  return Number(row.count) + 1;
}

export function reserveReceiptCopy(
  target: ReceiptTarget,
  actorId: number,
  method: 'silent' | 'dialog',
  printerName: string,
  source: 'sale' | 'history' | null,
) {
  const db = getDb();
  return db.transaction(() => {
    const copy = nextReceiptCopy(target);
    const result = createActivityLog({
      user_id: actorId,
      entity: definitions[target.kind].entity,
      entity_id: target.id,
      action: PENDING,
      details: JSON.stringify({
        copy_number: copy,
        method,
        printer_name: printerName,
        source,
      }),
    });
    return { id: Number(result.lastInsertRowid), copy };
  })();
}

export function finishReceiptCopy(
  target: ReceiptTarget,
  logId: number,
  success: boolean,
) {
  const { entity, action } = definitions[target.kind];
  const result = getDb()
    .prepare(
      `
    UPDATE activity_logs SET action = ?
    WHERE id = ? AND entity = ? AND entity_id = ? AND action = ?
  `,
    )
    .run(success ? action : FAILED, logId, entity, target.id, PENDING);
  if (result.changes !== 1) {
    throw new Error('تعذر تأكيد نتيجة تسجيل النسخة');
  }
}
