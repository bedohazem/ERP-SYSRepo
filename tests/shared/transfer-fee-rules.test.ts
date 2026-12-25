import { describe, expect, it } from 'vitest';
import {
  defaultPaymentMethodSettings,
  normalizePaymentMethodSettings,
} from '../../src/shared/payment-method-settings';
import {
  calculateTransferFee,
  configuredTransferFee,
  transferFeeFromDraft,
} from '../../src/shared/transfer-fee-rules';

describe('configured outgoing transfer fee rules', () => {
  const rule = { percent: 0.1, fixed: 0, min: 0.5, max: 20 };
  it('calculates cents, limits and zero-payment behavior', () => {
    expect(calculateTransferFee(5000, rule)).toBe(5);
    expect(calculateTransferFee(20, rule)).toBe(0.5);
    expect(calculateTransferFee(50000, rule)).toBe(20);
    expect(calculateTransferFee(0, rule)).toBe(0);
    expect(
      calculateTransferFee(15, { percent: 0.1, fixed: 1, min: 0, max: null }),
    ).toBe(1.02);
  });
  it('retains older settings and permits actual-fee overrides including zero', () => {
    const defaults = defaultPaymentMethodSettings();
    expect(normalizePaymentMethodSettings(defaults)).toEqual(defaults);
    const settings = normalizePaymentMethodSettings({
      ...defaults,
      owner_bank: { ...defaults.owner_bank, transfer_fee: rule },
    });
    expect(configuredTransferFee(settings, 'bank_transfer', 5000)).toBe(5);
    expect(transferFeeFromDraft(settings, 'owner_bank', 5000, '0')).toBe(0);
    expect(transferFeeFromDraft(settings, 'owner_bank', 5000, '5.25')).toBe(
      5.25,
    );
    expect(() => configuredTransferFee(settings, 'owner_bank', 0, 1)).toThrow();
    expect(() => calculateTransferFee(100, { ...rule, max: 0.1 })).toThrow();
  });
});
