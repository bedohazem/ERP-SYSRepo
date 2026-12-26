import { getDb } from '../db';
import { createCashMovement } from './cash.repo';
import { createCriticalActivityLog } from './activity.repo';
import { getPaymentMethodCatalog } from './payment-method-settings.repo';
import { configuredTransferFee } from '../../../shared/transfer-fee-rules';
import {
  normalizeSupplierTransferFee,
  supplierTransferCashTotal,
} from '../../../shared/supplier-transfer-fee';

export const FEE_SOURCE_TABLE = {
  batch: 'supplier_payment_batches',
  purchase: 'purchase_invoices',
  advance: 'supplier_account_credits',
  liability: 'store_liability_payments',
  transfer: 'cash_movements',
  // حركة رد فلوس لعميل: مرتجع أو استبدال أو إلغاء فاتورة بيع.
  refund: 'cash_movements',
  // حركة إرجاع فلوس لمورد بسبب إلغاء مرتجع شراء.
  purchase_return: 'cash_movements',
} as const;
export type FeeSource = keyof typeof FEE_SOURCE_TABLE;
type FeeInput = {
  supplierId?: number;
  liabilityId?: number;
  /** رقم عملية العميل الظاهر للمستخدم، مثل RET-00001. */
  reference?: string;
  cashAmount: number;
  fee: number;
  account: string;
  actorId: number;
  businessDate: string;
  shiftId: number | null;
};
export function resolveOutgoingTransferFee(
  account: string,
  cashAmount: number,
  override?: number,
): number {
  return configuredTransferFee(
    getPaymentMethodCatalog(),
    account,
    cashAmount,
    override,
  );
}
export function recordLinkedTransferFee(
  input: FeeInput & { source: FeeSource; sourceId: number },
): number | null {
  const fee = normalizeSupplierTransferFee(input.fee);
  supplierTransferCashTotal(input.cashAmount, fee);
  if (!fee) return null;
  const db = getDb();
  const table = FEE_SOURCE_TABLE[input.source];
  const label = {
    batch: `دفعة مورد #${input.sourceId}`,
    purchase: `فاتورة شراء #${input.sourceId}`,
    advance: `دفعة مقدمة #${input.sourceId}`,
    liability: `دفعة التزام #${input.sourceId}`,
    transfer: `بين الحسابات #${input.sourceId}`,
    refund: `رد مبلغ لعميل ${input.reference}`,
    purchase_return: `إلغاء مرتجع شراء ${input.reference}`,
  }[input.source];
  return db.transaction(() => {
    const title = 'رسوم تحويل ' + label;
    const category = 'رسوم التحويل';
    const notes =
      input.source === 'liability'
        ? 'رسوم مستقلة عن أصل الالتزام #' + input.liabilityId
        : input.source === 'transfer'
          ? 'رسوم مستقلة عن أصل التحويل #' + input.sourceId
          : input.source === 'refund'
            ? 'رسوم مستقلة عن المبلغ المردود للعميل ' + input.reference
            : input.source === 'purchase_return'
              ? 'رسوم مستقلة عن المبلغ المرجع للمورد #' + input.supplierId
              : 'رسوم مستقلة عن أصل دفعة المورد #' + input.supplierId;
    const result = db
      .prepare(
        'INSERT INTO expenses (title, category, amount, payment_method, notes, created_by, business_date, shift_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        title,
        category,
        fee,
        input.account,
        notes,
        input.actorId,
        input.businessDate,
        input.shiftId,
      );
    const id = Number(result.lastInsertRowid);
    createCashMovement({
      type: 'expense',
      direction: 'out',
      amount: fee,
      payment_method: input.account,
      reference_id: id,
      reference_type: 'expense',
      notes: title,
      created_by: input.actorId,
      business_date: input.businessDate,
      shift_id: input.shiftId,
    });
    createCriticalActivityLog({
      user_id: input.actorId,
      action: 'expense_created',
      entity: 'expenses',
      entity_id: id,
      details: JSON.stringify({
        title,
        category,
        amount: fee,
        payment_method: input.account,
        ...(input.source === 'liability'
          ? { liability_id: input.liabilityId }
          : input.source === 'transfer'
            ? {}
            : input.source === 'refund'
              ? { reference: input.reference }
              : { supplier_id: input.supplierId }),
        source_type: table,
        source_id: input.sourceId,
        ...(input.source === 'batch'
          ? { supplier_payment_batch_id: input.sourceId }
          : {}),
        business_date: input.businessDate,
        shift_id: input.shiftId,
      }),
    });
    const linked = db
      .prepare(
        'UPDATE ' +
          table +
          ' SET transfer_fee_expense_id = ? WHERE id = ? AND transfer_fee_expense_id IS NULL',
      )
      .run(id, input.sourceId);
    if (linked.changes !== 1) throw new Error('تعذر ربط رسوم التحويل بالعملية');
    return id;
  })();
}
export function recordSupplierTransferFee(
  input: FeeInput & { batchId: number },
): number | null {
  return recordLinkedTransferFee({
    ...input,
    source: 'batch',
    sourceId: input.batchId,
  });
}
export function getLinkedTransferFee(source: FeeSource, sourceId: number) {
  return getDb()
    .prepare(
      'SELECT e.id, e.amount, e.payment_method, e.cancelled_at FROM ' +
        FEE_SOURCE_TABLE[source] +
        ' b JOIN expenses e ON e.id = b.transfer_fee_expense_id WHERE b.id = ?',
    )
    .get(sourceId) as
    | {
        id: number;
        amount: number;
        payment_method: string;
        cancelled_at: string | null;
      }
    | undefined;
}
export function getSupplierTransferFee(batchId: number) {
  return getLinkedTransferFee('batch', batchId);
}

export type TransferFeeSource = {
  kind: 'expense' | 'liability' | 'supplier' | 'transfer' | 'refund';
  id: number;
  active: boolean;
};

/*
 * العملية الأصلية التي يتبعها مصروف الرسوم.
 * لو الدفعة اتعدلت فأكثر من صف يشير لنفس الرسوم،
 * والأولوية للصف الفعال.
 */
export function findTransferFeeSource(
  feeExpenseId: number,
): TransferFeeSource | null {
  const row = getDb()
    .prepare(
      `
      SELECT kind, id, active
      FROM (
        SELECT 'expense' AS kind, id, cancelled_at IS NULL AS active
        FROM expenses WHERE transfer_fee_expense_id = @id
        UNION ALL
        SELECT 'liability', id, cancelled_at IS NULL
        FROM store_liability_payments WHERE transfer_fee_expense_id = @id
        UNION ALL
        SELECT
          CASE WHEN type = 'transfer' THEN 'transfer' ELSE 'refund' END,
          id,
          cancelled_at IS NULL AND replacement_movement_id IS NULL
        FROM cash_movements WHERE transfer_fee_expense_id = @id
        UNION ALL
        SELECT 'supplier', id, cancelled_at IS NULL
        FROM supplier_payment_batches WHERE transfer_fee_expense_id = @id
        UNION ALL
        SELECT 'supplier', id, IFNULL(status, 'active') <> 'cancelled'
        FROM purchase_invoices WHERE transfer_fee_expense_id = @id
        UNION ALL
        SELECT 'supplier', id, cancelled_at IS NULL
        FROM supplier_account_credits WHERE transfer_fee_expense_id = @id
      )
      ORDER BY active DESC, id DESC
      LIMIT 1
      `,
    )
    .get({ id: feeExpenseId }) as
    { kind: TransferFeeSource['kind']; id: number; active: number } | undefined;

  return row
    ? { kind: row.kind, id: Number(row.id), active: row.active === 1 }
    : null;
}
