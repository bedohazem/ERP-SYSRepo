import { describe, expect, it } from 'vitest';
import {
  calculateBulkPrices,
  normalizePriceCommand,
  validateCatalogPrices,
} from '../../src/shared/price-management';

// ERP_PRICE_MANAGEMENT_V17
const initial = { sell_price: 145, discount_price: 100 };
const bulk = (
  direction: 'increase' | 'decrease',
  unit: 'amount' | 'percent',
  amount: number,
) => ({ kind: 'bulk' as const, direction, unit, amount });

describe('price management', () => {
  it('increases and decreases both prices with the existing whole-pound policy', () => {
    expect(
      calculateBulkPrices(initial, bulk('increase', 'percent', 10)),
    ).toEqual({ sell_price: 160, discount_price: 110 });
    expect(
      calculateBulkPrices(initial, bulk('decrease', 'percent', 10)),
    ).toEqual({ sell_price: 131, discount_price: 90 });
    expect(
      calculateBulkPrices(initial, bulk('increase', 'amount', 20)),
    ).toEqual({ sell_price: 165, discount_price: 120 });
    expect(
      calculateBulkPrices(initial, bulk('decrease', 'amount', 20)),
    ).toEqual({ sell_price: 125, discount_price: 80 });
    expect(initial).toEqual({ sell_price: 145, discount_price: 100 });
  });
  it('does not create discounts on products without discounts', () => {
    expect(
      calculateBulkPrices(
        { sell_price: 150, discount_price: null },
        bulk('increase', 'amount', 20),
      ),
    ).toEqual({ sell_price: 170, discount_price: null });
  });
  it('rejects invalid prices, including those invalid after rounding', () => {
    expect(() =>
      calculateBulkPrices(initial, bulk('decrease', 'amount', 100)),
    ).toThrow();
    expect(() =>
      calculateBulkPrices(
        { sell_price: 10, discount_price: 9 },
        bulk('decrease', 'percent', 90),
      ),
    ).toThrow();
    expect(() =>
      calculateBulkPrices(
        { sell_price: 100, discount_price: 0 },
        bulk('increase', 'amount', 10),
      ),
    ).toThrow();
    expect(() =>
      validateCatalogPrices({ sell_price: 10, discount_price: 9.8 }),
    ).toThrow();
    expect(() =>
      validateCatalogPrices({ sell_price: -0.1, discount_price: null }),
    ).toThrow();
    expect(() =>
      normalizePriceCommand(bulk('decrease', 'percent', 100)),
    ).toThrow();
    expect(() =>
      normalizePriceCommand({
        ...bulk('increase', 'amount', 20),
        amount: '20',
      }),
    ).toThrow();
    expect(() =>
      normalizePriceCommand({
        ...bulk('increase', 'amount', 20),
        amount: true,
      }),
    ).toThrow();
    expect(() =>
      normalizePriceCommand(bulk('increase', 'amount', NaN)),
    ).toThrow();
  });
  // ERP_PRICE_MANAGEMENT_V18
  it('keeps explicit bulk category scopes and rejects malformed identifiers', () => {
    const command = bulk('increase', 'amount', 20);
    expect(normalizePriceCommand(command)).toEqual(command);
    expect(normalizePriceCommand({ ...command, category_id: 12 })).toEqual({
      ...command,
      category_id: 12,
    });
    expect(normalizePriceCommand({ ...command, category_id: null })).toEqual({
      ...command,
      category_id: null,
    });
    for (const category_id of [0, -1, 1.5, '12', true, NaN, Infinity, {}, []]) {
      expect(() =>
        normalizePriceCommand({ ...command, category_id }),
      ).toThrow();
    }
  });
  it('allows clearing a discount when editing a single price', () => {
    expect(
      normalizePriceCommand({
        kind: 'single',
        variant_id: 1,
        expected: initial,
        next: { sell_price: 180, discount_price: null },
      }),
    ).toEqual({
      kind: 'single',
      variant_id: 1,
      expected: initial,
      next: { sell_price: 180, discount_price: null },
    });
  });
});
