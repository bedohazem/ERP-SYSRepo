import { describe, expect, it } from 'vitest';
import {
  normalizeSupplierTransferFee,
  supplierTransferCashTotal,
} from '../../src/shared/supplier-transfer-fee';

describe('supplier transfer fees', () => {
  it('keeps the actual fee in cents and separates principal from cash out', () => {
    expect(normalizeSupplierTransferFee(undefined)).toBe(0);
    expect(supplierTransferCashTotal(5000, 5.25)).toBe(5005.25);
    expect(supplierTransferCashTotal(5000, 0)).toBe(5000);
  });
  it('rejects invalid amounts and fees without principal', () => {
    for (const value of [-1, NaN, Infinity, '5', 1.234])
      expect(() => normalizeSupplierTransferFee(value)).toThrow();
    expect(() => supplierTransferCashTotal(0, 1)).toThrow();
  });
});
