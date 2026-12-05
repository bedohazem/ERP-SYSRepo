import { getDb } from '../db';
import { createActivityLog } from './activity.repo';
import {
  RECEIPT_HISTORY_PAGE_SIZE,
  type ReceiptKind,
  type ReceiptTarget,
  type ReceiptPrintSummary,
  type ReceiptPrintHistory,
  type ReceiptPrintHistoryRow,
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
  source: 'sale' | 'history' | 'shift_close' | null,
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

export function getReceiptPrintSummary(
  target: ReceiptTarget,
): ReceiptPrintSummary {
  const { entity, action } = definitions[target.kind];
  const row = getDb()
    .prepare(
      `
    SELECT
      COALESCE(SUM(CASE WHEN action = ? THEN 1 ELSE 0 END),0) AS successful,
      COALESCE(SUM(CASE WHEN action = ? THEN 1 ELSE 0 END),0) AS failed,
      COALESCE(SUM(CASE WHEN action = ? THEN 1 ELSE 0 END),0) AS pending
    FROM activity_logs
    WHERE entity = ? AND entity_id = ? AND action IN (?, ?, ?)
  `,
    )
    .get(
      action,
      FAILED,
      PENDING,
      entity,
      target.id,
      action,
      FAILED,
      PENDING,
    ) as {
    successful: number;
    failed: number;
    pending: number;
  };
  return { ...target, ...row, nextCopy: row.successful + row.pending + 1 };
}

export function getReceiptPrintHistory(
  target: ReceiptTarget,
  requestedPage = 1,
): ReceiptPrintHistory {
  const summary = getReceiptPrintSummary(target);
  const { entity, action } = definitions[target.kind];
  const total = summary.successful + summary.failed + summary.pending;
  const totalPages = Math.max(1, Math.ceil(total / RECEIPT_HISTORY_PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  // Number historical success records in insertion order, before pagination.
  // Explicit stored copy numbers are authoritative for new records.
  const records = getDb()
    .prepare(
      `
    WITH journal AS (
      SELECT al.id, al.action, al.details, al.created_at,
        u.name AS user_name, u.username,
        SUM(CASE WHEN al.action IN (?, ?) THEN 1 ELSE 0 END)
          OVER (ORDER BY al.id ROWS UNBOUNDED PRECEDING) AS sequence_number
      FROM activity_logs al LEFT JOIN users u ON u.id = al.user_id
      WHERE al.entity = ? AND al.entity_id = ? AND al.action IN (?, ?, ?)
    )
    SELECT * FROM journal ORDER BY id DESC LIMIT ? OFFSET ?
  `,
    )
    .all(
      action,
      PENDING,
      entity,
      target.id,
      action,
      FAILED,
      PENDING,
      RECEIPT_HISTORY_PAGE_SIZE,
      (page - 1) * RECEIPT_HISTORY_PAGE_SIZE,
    ) as Array<{
    id: number;
    action: string;
    details: string | null;
    created_at: string;
    user_name: string | null;
    username: string | null;
    sequence_number: number;
  }>;
  const rows: ReceiptPrintHistoryRow[] = records.map((r) => {
    let details: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(r.details || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        details = parsed as Record<string, unknown>;
    } catch {
      /* Historical malformed details remain readable. */
    }
    const copy = details.copy_number;
    const explicit =
      typeof copy === 'number' && Number.isSafeInteger(copy) && copy > 0;
    const status =
      r.action === action
        ? 'success'
        : r.action === FAILED
          ? 'failed'
          : 'pending';
    return {
      id: r.id,
      copyNumber: explicit
        ? (copy as number)
        : status === 'success'
          ? r.sequence_number
          : null,
      legacy: !explicit,
      status,
      userName: r.user_name,
      username: r.username,
      createdAt: r.created_at,
      printerName:
        typeof details.printer_name === 'string' ? details.printer_name : null,
      method:
        details.method === 'silent' || details.method === 'dialog'
          ? details.method
          : null,
      source:
        details.source === 'sale' ||
        details.source === 'history' ||
        details.source === 'shift_close'
          ? details.source
          : null,
    };
  });
  return { summary, rows, page, totalPages };
}
