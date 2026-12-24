import { createHash } from 'node:crypto';
import { getDb } from '../db';
import {
  calculateBulkPrices,
  normalizePriceCommand,
  sameCatalogPrices,
  type PriceChange,
  type PricePreview,
  type PriceRow,
} from '../../../shared/price-management';

// ERP_PRICE_MANAGEMENT_V17
export function listActiveProductPrices(): PriceRow[] {
  return getDb()
    .prepare(
      `
    SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name,
      p.category_id, c.name AS category_name, v.barcode, v.size, v.color,
      v.sell_price, v.discount_price
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE v.is_active = 1 AND p.is_active = 1
    ORDER BY v.id ASC
  `,
    )
    .all() as PriceRow[];
}

export function previewProductPrices(input: unknown): PricePreview {
  const command = normalizePriceCommand(input);
  const active = listActiveProductPrices();
  // ERP_PRICE_MANAGEMENT_V18: enforce category scope on the server, including apply.
  const rows =
    command.kind === 'single'
      ? active.filter((row) => row.variant_id === command.variant_id)
      : command.category_id === undefined
        ? active
        : active.filter((row) => row.category_id === command.category_id);
  if (command.kind === 'bulk' && !rows.length) {
    throw new Error('لا توجد أصناف نشطة في نطاق التعديل المحدد');
  }
  if (command.kind === 'single' && rows.length !== 1)
    throw new Error('الصنف غير موجود أو معطل');
  const changes: PriceChange[] = [];
  for (const row of rows) {
    try {
      if (
        command.kind === 'single' &&
        !sameCatalogPrices(row, command.expected)
      ) {
        throw new Error(
          'السعر اتغير منذ فتح الشاشة؛ حدّث البيانات وحاول مرة أخرى',
        );
      }
      const after =
        command.kind === 'single'
          ? command.next
          : calculateBulkPrices(row, command);
      if (!sameCatalogPrices(row, after)) changes.push({ row, after });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'تعذر حساب السعر';
      throw new Error(
        `${row.product_name} (${row.barcode || row.variant_id}): ${message}`,
      );
    }
  }
  // A preview is bound to the command and complete active scope, not the current page.
  const token = createHash('sha256')
    .update(JSON.stringify({ command, rows, changes }))
    .digest('hex');
  return { token, total: rows.length, changes };
}

export function applyProductPrices(
  input: unknown,
  token: string,
): PricePreview {
  const db = getDb();
  return db.transaction(() => {
    const preview = previewProductPrices(input);
    if (preview.token !== token)
      throw new Error('الأسعار أو حالة الأصناف اتغيرت؛ اعمل معاينة جديدة');
    if (!preview.changes.length) throw new Error('لا توجد أسعار بحاجة للتعديل');
    const update = db.prepare(`
      UPDATE product_variants SET sell_price = ?, discount_price = ?
      WHERE id = ? AND is_active = 1
        AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.is_active = 1)
    `);
    for (const { row, after } of preview.changes) {
      if (
        update.run(after.sell_price, after.discount_price, row.variant_id)
          .changes !== 1
      ) {
        throw new Error('تعذر حفظ أحد الأسعار؛ لم يتم تطبيق أي تعديل');
      }
    }
    return preview;
  })();
}
