import {
  preciseAdd,
  preciseDivide,
  preciseMultiply,
  roundMoney,
} from './money';

// ERP_PRICE_MANAGEMENT_V17
export type CatalogPrices = {
  sell_price: number;
  discount_price: number | null;
};

export type PriceRow = CatalogPrices & {
  variant_id: number;
  product_id: number;
  product_name: string;
  category_id: number | null;
  category_name: string | null;
  barcode: string | null;
  size: string | null;
  color: string | null;
};

export type PriceCommand =
  | {
      kind: 'single';
      variant_id: number;
      expected: CatalogPrices;
      next: CatalogPrices;
    }
  | {
      kind: 'bulk';
      direction: 'increase' | 'decrease';
      unit: 'percent' | 'amount';
      amount: number;
      // ERP_PRICE_MANAGEMENT_V18: omitted = all; null = uncategorized.
      category_id?: number | null;
    };

export type PriceChange = {
  row: PriceRow;
  after: CatalogPrices;
};

export type PricePreview = {
  token: string;
  total: number;
  changes: PriceChange[];
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('بيانات تعديل الأسعار غير صحيحة');
  }
  return value as Record<string, unknown>;
}

function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('قيمة السعر أو التعديل غير صحيحة');
  }
  return value;
}

function rawPrices(value: unknown): CatalogPrices {
  const input = record(value);
  return {
    sell_price: numeric(input.sell_price),
    discount_price:
      input.discount_price === null ? null : numeric(input.discount_price),
  };
}

function roundedPrice(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error('السعر الناتج غير صحيح أو أقل من صفر');
  }
  const price = roundMoney(value);
  if (!Number.isSafeInteger(price)) throw new Error('السعر الناتج كبير جدًا');
  return price;
}

export function validateCatalogPrices(value: CatalogPrices): CatalogPrices {
  const sell_price = roundedPrice(value.sell_price);
  const discount_price =
    value.discount_price === null ? null : roundedPrice(value.discount_price);
  if (
    discount_price !== null &&
    (discount_price <= 0 || discount_price >= sell_price)
  ) {
    throw new Error(
      'السعر بعد الخصم يجب أن يكون أكبر من صفر وأقل من سعر البيع الأصلي',
    );
  }
  return { sell_price, discount_price };
}

export function normalizePriceCommand(value: unknown): PriceCommand {
  const input = record(value);
  if (input.kind === 'single') {
    const variant_id = numeric(input.variant_id);
    if (!Number.isSafeInteger(variant_id) || variant_id <= 0) {
      throw new Error('رقم الصنف غير صحيح');
    }
    return {
      kind: 'single',
      variant_id,
      expected: rawPrices(input.expected),
      next: validateCatalogPrices(rawPrices(input.next)),
    };
  }
  if (
    input.kind !== 'bulk' ||
    (input.direction !== 'increase' && input.direction !== 'decrease') ||
    (input.unit !== 'percent' && input.unit !== 'amount')
  ) {
    throw new Error('نوع تعديل الأسعار غير صحيح');
  }
  const amount = numeric(input.amount);
  if (
    amount <= 0 ||
    amount > Number.MAX_SAFE_INTEGER ||
    (input.unit === 'percent' &&
      input.direction === 'decrease' &&
      amount >= 100)
  ) {
    throw new Error('اكتب قيمة موجبة؛ نسبة التخفيض يجب أن تكون أقل من 100%');
  }
  const category = input.category_id;
  if (
    category !== undefined &&
    category !== null &&
    (typeof category !== 'number' ||
      !Number.isSafeInteger(category) ||
      category <= 0)
  ) {
    throw new Error('رقم التصنيف غير صحيح');
  }
  return {
    kind: 'bulk',
    direction: input.direction,
    unit: input.unit,
    amount,
    ...(category === undefined ? {} : { category_id: category }),
  };
}

export function calculateBulkPrices(
  before: CatalogPrices,
  command: Extract<PriceCommand, { kind: 'bulk' }>,
): CatalogPrices {
  // Reject invalid legacy discounts instead of deleting or silently clamping them.
  validateCatalogPrices(before);
  const signed =
    command.direction === 'increase' ? command.amount : -command.amount;
  const adjust = (price: number) =>
    command.unit === 'percent'
      ? preciseAdd(price, preciseDivide(preciseMultiply(price, signed), 100))
      : preciseAdd(price, signed);
  const after = validateCatalogPrices({
    sell_price: adjust(before.sell_price),
    discount_price:
      before.discount_price === null ? null : adjust(before.discount_price),
  });
  if (after.sell_price <= 0)
    throw new Error('التعديل الجماعي لا يسمح بسعر بيع صفر');
  return after;
}

export function sameCatalogPrices(a: CatalogPrices, b: CatalogPrices): boolean {
  return a.sell_price === b.sell_price && a.discount_price === b.discount_price;
}
