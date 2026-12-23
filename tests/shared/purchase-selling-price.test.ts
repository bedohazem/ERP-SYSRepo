import { describe, expect, it } from 'vitest';
import { getPurchaseEffectiveSellingPrice } from '../../src/shared/purchase-selling-price';

describe('purchase selling price display', () => {
  // ERP_PURCHASE_EFFECTIVE_SELLING_PRICE_V16
  it('displays the actual discounted price without changing the original', () => {
    const item = { sell_price: 145, discount_price: 100 };
    expect(getPurchaseEffectiveSellingPrice(item)).toBe(100);
    expect(item.sell_price).toBe(145);
  });

  it('uses the original when there is no valid cheaper discount price', () => {
    for (const discount_price of [null, 0, 145, 160, -5, NaN]) {
      expect(
        getPurchaseEffectiveSellingPrice({ sell_price: 145, discount_price }),
      ).toBe(145);
    }
  });

  it('supports normal no-discount prices and decimal amounts', () => {
    expect(getPurchaseEffectiveSellingPrice({ sell_price: 145 })).toBe(145);
    expect(
      getPurchaseEffectiveSellingPrice({
        sell_price: 199.99,
        discount_price: 149.95,
      }),
    ).toBe(149.95);
  });
});
