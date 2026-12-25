import { getDb } from '../db';
import { createCashMovement } from './cash.repo';
import { createCriticalActivityLog } from './activity.repo';
import { getPaymentMethodCatalog } from './payment-method-settings.repo';
import { configuredTransferFee } from '../../../shared/transfer-fee-rules';
import {
  normalizeSupplierTransferFee,
  supplierTransferCashTotal,
} from '../../../shared/supplier-transfer-fee';

const SOURCE_TABLE = {
  batch: 'supplier_payment_batches',
  purchase: 'purchase_invoices',
  advance: 'supplier_account_credits',
} as const;
type FeeSource = keyof typeof SOURCE_TABLE;
type FeeInput = {
  supplierId: number;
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
  const table = SOURCE_TABLE[input.source];
  const sourceLabel =
    input.source === 'batch'
      ? 'دفعة مورد'
      : input.source === 'purchase'
        ? 'فاتورة شراء'
        : 'دفعة مقدمة';
  return db.transaction(() => {
    const title = 'رسوم تحويل ' + sourceLabel + ' #' + input.sourceId;
    const category = 'رسوم التحويل';
    const notes = 'رسوم مستقلة عن أصل دفعة المورد #' + input.supplierId;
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
        supplier_id: input.supplierId,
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
        SOURCE_TABLE[source] +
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
