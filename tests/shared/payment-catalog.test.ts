import { describe, expect, it } from 'vitest';
import {
  defaultPaymentMethodSettings,
  normalizePaymentMethodSettings,
  configuredPaymentOptions,
  configuredAccountLabel,
  paymentAccountOptions,
  cashierCanUsePaymentAccount,
  type PaymentMethodCatalog,
} from '../../src/shared/payment-method-settings';
import {
  configuredTransferFee,
  EMPTY_TRANSFER_FEE_RULE,
} from '../../src/shared/transfer-fee-rules';

describe('V22D payment catalog', () => {
  it('uses a single label for aliases and preserves separate card and Fawry accounts', () => {
    const code = 'fa_' + 'a'.repeat(32);
    const catalog: PaymentMethodCatalog = {
      ...defaultPaymentMethodSettings(),
      [code]: {
        enabled: true,
        label: 'Visa independent',
        cashier_enabled: true,
        transfer_fee: { ...EMPTY_TRANSFER_FEE_RULE, percent: 1 },
      },
    };
    catalog.fawry_machine = { enabled: true, label: 'Fawry POS' };
    expect(configuredAccountLabel(catalog, 'card')).toBe('Fawry POS');
    expect(configuredAccountLabel(catalog, 'fawry_machine')).toBe('Fawry POS');
    expect(configuredAccountLabel(catalog, code)).toBe('Visa independent');
    const options = paymentAccountOptions(catalog, 'cashier', 'customer');
    expect(options).toContainEqual({ value: code, label: 'Visa independent' });
    expect(options).toContainEqual({ value: 'card', label: 'Fawry POS' });
    expect(configuredTransferFee(catalog, code, 300)).toBe(3);
    catalog[code].enabled = false;
    expect(
      configuredPaymentOptions(options, catalog).some((x) => x.value === code),
    ).toBe(false);
    expect(
      configuredPaymentOptions(options, catalog, { allowDisabled: true }).some(
        (x) => x.value === code,
      ),
    ).toBe(true);
  });
  it('protects the till and safe, and keeps restricted accounts out of cashier options', () => {
    const settings = defaultPaymentMethodSettings();
    expect(() =>
      normalizePaymentMethodSettings({
        ...settings,
        store_safe: { enabled: true, label: null, cashier_enabled: true },
      }),
    ).toThrow();
    expect(() =>
      normalizePaymentMethodSettings({
        ...settings,
        store_cash: { enabled: true, label: null, cashier_enabled: false },
      }),
    ).toThrow();
    settings.owner_bank = {
      enabled: true,
      label: 'My bank',
      cashier_enabled: false,
    };
    expect(cashierCanUsePaymentAccount(settings, 'bank_transfer')).toBe(false);
    expect(
      paymentAccountOptions(settings, 'cashier', 'customer').some(
        (x) => x.value === 'bank_transfer' || x.value === 'store_safe',
      ),
    ).toBe(false);
    expect(
      paymentAccountOptions(settings, 'admin', 'customer').map((x) => x.value),
    ).toContain('store_safe');
  });
});
