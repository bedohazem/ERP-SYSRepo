// ERP_PURCHASE_EFFECTIVE_SELLING_PRICE_V16
// Display-only effective selling price. Does not affect purchase costs or invoices.
export function getPurchaseEffectiveSellingPrice(item: {
  sell_price: number;
  discount_price?: number | null;
}): number {
  const original = Number(item.sell_price);
  const candidate =
    item.discount_price == null ? NaN : Number(item.discount_price);

  if (!Number.isFinite(original) || original < 0) return 0;
  return Number.isFinite(candidate) && candidate > 0 && candidate < original
    ? candidate
    : original;
}
