import { roundMoney } from './money';

export const SALES_DISCOUNT_LIMIT_KEY = 'sales_discount_limit';
export const DISCOUNT_LIMIT_EXCEEDED = 'DISCOUNT_LIMIT_EXCEEDED';

export type SalesDiscountLimit = {
  enabled: boolean;
  /** أقصى نسبة خصم للكاشير من غير موافقة مدير. */
  max_percent: number;
};

export type DiscountLimitExceededDetails = {
  /** حد الإعدادات، أو نسبة أعلى سبق قبولها على نفس العملية. */
  allowed_percent: number;
  requested_percent: number;
  requested_discount: number;
  allowed_discount: number;
};

export const DEFAULT_SALES_DISCOUNT_LIMIT: SalesDiscountLimit = {
  enabled: true,
  max_percent: 10,
};

export function isDiscountPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
  );
}

export function discountPercent(discount: number, base: number): number {
  return base > 0 ? (discount / base) * 100 : 0;
}

/*
 * null = الخصم مسموح.
 * المقارنة بالجنيه بعد التقريب حتى لا يُرفض خصم 10% مكتوب كنسبة
 * بسبب فرق التقريب فقط.
 */
export function checkDiscountLimit(input: {
  limit: SalesDiscountLimit;
  /** قيمة العملية قبل الخصم اليدوي. */
  base: number;
  discount: number;
  /** نسبة سبق قبولها على نفس العملية قبل تعديلها. */
  previousPercent?: number;
}): DiscountLimitExceededDetails | null {
  if (!input.limit.enabled) return null;

  const allowedPercent = Math.max(
    input.limit.max_percent,
    input.previousPercent ?? 0,
  );
  const allowed = roundMoney((input.base * allowedPercent) / 100);
  const discount = roundMoney(input.discount);

  if (discount <= allowed) return null;

  return {
    allowed_percent: Math.round(allowedPercent * 10) / 10,
    requested_percent:
      Math.round(discountPercent(discount, input.base) * 10) / 10,
    requested_discount: discount,
    allowed_discount: allowed,
  };
}
