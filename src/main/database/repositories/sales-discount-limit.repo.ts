import { getDb } from '../db';
import { roundMoney } from '../../../shared/money';
import {
  checkDiscountLimit,
  DEFAULT_SALES_DISCOUNT_LIMIT,
  DISCOUNT_LIMIT_EXCEEDED,
  isDiscountPercent,
  SALES_DISCOUNT_LIMIT_KEY,
  type DiscountLimitExceededDetails,
  type SalesDiscountLimit,
} from '../../../shared/sales-discount-limit';

export class DiscountLimitExceededError extends Error {
  readonly code = DISCOUNT_LIMIT_EXCEEDED;

  constructor(readonly details: DiscountLimitExceededDetails) {
    super(
      `الخصم ${details.requested_discount} ج.م (${details.requested_percent}%) أكبر من المسموح للكاشير ${details.allowed_percent}%، ويحتاج موافقة مدير`,
    );
    this.name = 'DiscountLimitExceededError';
  }
}

export function getSalesDiscountLimit(): SalesDiscountLimit {
  const row = getDb()
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(SALES_DISCOUNT_LIMIT_KEY) as { value: string } | undefined;

  if (!row) return { ...DEFAULT_SALES_DISCOUNT_LIMIT };

  try {
    const saved = JSON.parse(row.value) as Partial<SalesDiscountLimit> | null;

    if (
      typeof saved?.enabled === 'boolean' &&
      isDiscountPercent(saved.max_percent)
    ) {
      return { enabled: saved.enabled, max_percent: saved.max_percent };
    }
  } catch {
    // قيمة تالفة: نرجع للحد الافتراضي بدل ما نفتح الخصم.
  }

  return { ...DEFAULT_SALES_DISCOUNT_LIMIT };
}

export function saveSalesDiscountLimit(
  input: SalesDiscountLimit,
): SalesDiscountLimit {
  if (
    typeof input.enabled !== 'boolean' ||
    !isDiscountPercent(input.max_percent)
  ) {
    throw new Error('حد خصم الكاشير لازم يكون نسبة من 0 إلى 100');
  }

  getDb()
    .prepare(
      `
      INSERT INTO app_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `,
    )
    .run(
      SALES_DISCOUNT_LIMIT_KEY,
      JSON.stringify({
        enabled: input.enabled,
        max_percent: input.max_percent,
      }),
    );

  return getSalesDiscountLimit();
}

/*
 * سعر البيع يصل من الواجهة، فأي نزول عن سعر المنتج المسجل
 * يُحسب خصمًا يدويًا. السعر المحفوظ على الفاتورة قبل تعديلها مقبول.
 */
export function getUnitPriceReduction(
  items: Array<{ variant_id: number; quantity: number; unit_price: number }>,
  previousUnitPrices?: Map<number, number>,
): number {
  const getPrice = getDb().prepare(
    `
    SELECT
      CASE
        WHEN discount_price > 0 AND discount_price < sell_price
        THEN discount_price
        ELSE sell_price
      END AS price
    FROM product_variants
    WHERE id = ?
    `,
  );

  return roundMoney(
    items.reduce((total, item) => {
      const variantId = Number(item.variant_id);
      const row = getPrice.get(variantId) as { price: number } | undefined;
      const reference = Math.min(
        Number(row?.price || 0),
        previousUnitPrices?.get(variantId) ?? Infinity,
      );
      const reduction = reference - Number(item.unit_price || 0);

      return total + Math.max(0, reduction) * Number(item.quantity || 0);
    }, 0),
  );
}

/** يرجع true لو الخصم فوق الحد واتقبل بموافقة مدير. */
export function assertDiscountLimit(input: {
  isAdmin: boolean;
  approvedBy?: number | null;
  base: number;
  discount: number;
  previousPercent?: number;
}): boolean {
  if (input.isAdmin) return false;

  const exceeded = checkDiscountLimit({
    limit: getSalesDiscountLimit(),
    base: input.base,
    discount: input.discount,
    previousPercent: input.previousPercent,
  });

  if (!exceeded) return false;
  if (!input.approvedBy) throw new DiscountLimitExceededError(exceeded);

  return true;
}
