import { getSupplierTransferFee } from './supplier-transfer-fees.repo';
import { getDb } from '../db';

export function getSaleAuditItems(saleId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      variant_id,
      product_name,
      barcode,
      size,
      color,
      quantity,
      unit_price,
      list_unit_price,
      is_gift,
      promotion_discount_value,
      line_total
    FROM sale_items
    WHERE sale_id = ?
    ORDER BY id ASC
  `,
    )
    .all(saleId);
}

export function getSaleAuditPayments(saleId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      payment_method,
      amount
    FROM sale_payments
    WHERE sale_id = ?
      AND payment_method <> 'split'
      AND amount > 0
    ORDER BY id ASC
  `,
    )
    .all(saleId);
}

export function getReturnAuditItems(returnId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      original_sale_item_id,
      variant_id,
      product_name,
      barcode,
      size,
      color,
      quantity,
      unit_price,
      list_unit_price,
      product_discount_value,
      line_total
    FROM sale_return_items
    WHERE return_id = ?
    ORDER BY id ASC
  `,
    )
    .all(returnId);
}

export function getReturnAuditPaymentMethod(returnId: number) {
  const row = getDb()
    .prepare(
      `
    SELECT payment_method
    FROM sale_returns
    WHERE id = ?
  `,
    )
    .get(returnId) as { payment_method: string | null } | undefined;

  return row?.payment_method ?? null;
}

export function getExchangeAuditItems(exchangeId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      sei.old_variant_id,
      sei.new_variant_id,

      old_product.name AS old_product_name,
      new_product.name AS new_product_name,

      old_variant.barcode AS old_barcode,
      new_variant.barcode AS new_barcode,

      old_variant.size AS old_size,
      new_variant.size AS new_size,

      old_variant.color AS old_color,
      new_variant.color AS new_color,

      sei.old_unit_price,
      sei.new_unit_price,

      sei.old_list_unit_price,
      sei.new_list_unit_price,

      sei.old_is_gift,
      sei.new_is_gift,

      sei.quantity

    FROM sale_exchange_items sei

    LEFT JOIN product_variants old_variant
      ON old_variant.id = sei.old_variant_id

    LEFT JOIN products old_product
      ON old_product.id = old_variant.product_id

    LEFT JOIN product_variants new_variant
      ON new_variant.id = sei.new_variant_id

    LEFT JOIN products new_product
      ON new_product.id = new_variant.product_id

    WHERE sei.exchange_id = ?

    ORDER BY sei.id ASC
  `,
    )
    .all(exchangeId);
}

export function getPurchaseAuditItems(purchaseId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      variant_id,
      product_name,
      barcode,
      size,
      color,
      quantity,
      unit_cost,
      previous_buy_price,
      line_total,
      supplier_price,
      price_units
    FROM purchase_items
    WHERE purchase_id = ?
    ORDER BY id ASC
  `,
    )
    .all(purchaseId);
}

export function getPurchaseAuditPayments(purchaseId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      payment_method,
      amount,
      notes
    FROM supplier_payments
    WHERE purchase_id = ?
    ORDER BY id ASC
  `,
    )
    .all(purchaseId);
}

export function getPurchaseReturnAuditItems(returnId: number) {
  return getDb()
    .prepare(
      `
    SELECT
      purchase_item_id,
      variant_id,
      product_name,
      barcode,
      size,
      color,
      quantity,
      unit_cost,
      line_total
    FROM purchase_return_items
    WHERE return_id = ?
    ORDER BY id ASC
  `,
    )
    .all(returnId);
}

export function getCustomerPaymentAuditSnapshot(batchId: number) {
  const db = getDb();

  const batch = db
    .prepare(
      `
    SELECT
      b.id,
      b.customer_id,
      c.name AS customer_name,
      b.sale_id,
      b.amount,
      b.payment_method,
      b.notes,
      b.shift_id,
      b.business_date,
      b.cancelled_at,
      b.cancel_reason,
      b.replacement_batch_id,
      CASE
        WHEN b.cancelled_at IS NULL THEN 'active'
        ELSE 'cancelled'
      END AS status
    FROM customer_payment_batches b
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.id = ?
  `,
    )
    .get(batchId) as Record<string, unknown> | undefined;

  if (!batch) {
    throw new Error('Customer payment audit snapshot not found.');
  }

  const allocations = db
    .prepare(
      `
    SELECT
      sale_id,
      amount,
      payment_method
    FROM customer_payments
    WHERE batch_id = ?
    ORDER BY id ASC
  `,
    )
    .all(batchId);

  return {
    ...batch,
    allocations,
  };
}

export function getSupplierPaymentAuditSnapshot(batchId: number) {
  const db = getDb();

  const batch = db
    .prepare(
      `
    SELECT
      b.id,
      b.supplier_id,
      s.name AS supplier_name,
      b.purchase_id,
      b.amount,
      b.cash_amount,
      b.rounding_adjustment,
      b.settle_full_balance,
      b.payment_method,
      b.notes,
      b.shift_id,
      b.business_date,
      b.cancelled_at,
      b.cancel_reason,
      b.replacement_batch_id,
      CASE
        WHEN b.cancelled_at IS NULL THEN 'active'
        ELSE 'cancelled'
      END AS status
    FROM supplier_payment_batches b
    LEFT JOIN suppliers s ON s.id = b.supplier_id
    WHERE b.id = ?
  `,
    )
    .get(batchId) as Record<string, unknown> | undefined;

  if (!batch) {
    throw new Error('Supplier payment audit snapshot not found.');
  }

  const allocations = db
    .prepare(
      `
    SELECT
      purchase_id,
      amount,
      payment_method
    FROM supplier_payments
    WHERE batch_id = ?
    ORDER BY id ASC
  `,
    )
    .all(batchId);

  return {
    ...batch,
    transfer_fee: getSupplierTransferFee(batchId) ?? null,
    allocations,
  };
}

export function getSaleAuditIdentity(saleId: number) {
  const row = getDb()
    .prepare(
      `
    SELECT
      s.customer_id,
      c.name AS customer_name,
      s.salesperson_id,
      s.salesperson_name,
      u.name AS cashier_name
    FROM sales s
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `,
    )
    .get(saleId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('Sale audit identity not found.');
  }

  return row;
}
