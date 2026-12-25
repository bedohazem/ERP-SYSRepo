import { describe, expect, it } from 'vitest';
import {
  configuredPaymentOptions,
  defaultPaymentMethodSettings,
  isConfiguredPaymentMethodEnabled,
  normalizePaymentMethodSettings,
} from '../../src/shared/payment-method-settings';
import { CASH_ACCOUNT_KEYS } from '../../src/shared/cash-accounts';

describe('optional payment method preferences', () => {
  it('preserves the legacy defaults and applies canonical account settings to aliases', () => {
    const settings = defaultPaymentMethodSettings();
    expect(Object.keys(settings)).toEqual([...CASH_ACCOUNT_KEYS]);
    expect(CASH_ACCOUNT_KEYS.every((key) => settings[key].enabled)).toBe(true);
    settings.owner_bank = { enabled: false, label: 'InstaPay' };
    expect(isConfiguredPaymentMethodEnabled('bank_transfer', settings)).toBe(
      false,
    );
    expect(isConfiguredPaymentMethodEnabled('owner_bank', settings)).toBe(
      false,
    );
    expect(isConfiguredPaymentMethodEnabled('bank', settings)).toBe(false);
    expect(isConfiguredPaymentMethodEnabled('cash', settings)).toBe(true);
    expect(isConfiguredPaymentMethodEnabled('unknown', settings)).toBe(false);
    const options = [
      { value: 'cash', label: 'Cash' },
      { value: 'bank_transfer', label: 'Bank' },
    ];
    expect(configuredPaymentOptions(options, settings)).toEqual([
      { value: 'cash', label: 'Cash', disabled: false },
    ]);
    expect(
      configuredPaymentOptions(options, settings, {
        retain: ['bank_transfer'],
      })[1],
    ).toMatchObject({ value: 'bank_transfer', disabled: true });
    expect(
      configuredPaymentOptions(options, settings, {
        current: ['owner_bank'],
      })[1],
    ).toEqual({
      value: 'bank_transfer',
      label: 'InstaPay (معطل)',
      disabled: false,
    });
    expect(options[1].label).toBe('Bank');
  });
  it('rejects unknown, incomplete or invalid preferences and cannot disable the till', () => {
    const defaults = defaultPaymentMethodSettings();
    expect(() =>
      normalizePaymentMethodSettings({
        ...defaults,
        fake: { enabled: true, label: null },
      }),
    ).toThrow();
    expect(() =>
      normalizePaymentMethodSettings({
        ...defaults,
        owner_bank: { enabled: 1, label: null },
      }),
    ).toThrow();
    expect(() =>
      normalizePaymentMethodSettings({
        ...defaults,
        store_cash: { enabled: false, label: null },
      }),
    ).toThrow();
    expect(
      normalizePaymentMethodSettings({
        ...defaults,
        owner_bank: { enabled: true, label: '  InstaPay  ' },
      }).owner_bank.label,
    ).toBe('InstaPay');
  });
});
