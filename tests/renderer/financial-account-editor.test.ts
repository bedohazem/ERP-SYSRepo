import { describe, expect, it } from 'vitest';
import { defaultPaymentMethodSettings } from '../../src/shared/payment-method-settings';
import {
  accountEditorDraft,
  isFixedAccount,
  updateBuiltInAccountSettings,
} from '../../src/renderer/utils/financial-account-editor';
import { CASH_ACCOUNT_KEYS } from '../../src/shared/cash-accounts';

describe('V23A unified account editor', () => {
  it('treats only drawer and safe as fixed and creates an editable account without a type selector', () => {
    expect(CASH_ACCOUNT_KEYS.filter(isFixedAccount)).toEqual([
      'store_cash',
      'store_safe',
    ]);
    expect(accountEditorDraft()).toMatchObject({
      kind: 'other',
      payment_enabled: true,
      cashier_enabled: false,
    });
  });
  it('renames, configures and disables legacy accounts without modifying other account codes', () => {
    const original = defaultPaymentMethodSettings();
    const draft = {
      ...accountEditorDraft(),
      name: 'Visa terminal',
      payment_enabled: false,
      cashier_enabled: true,
    };
    const updated = updateBuiltInAccountSettings(
      original,
      'fawry_machine',
      draft,
    );
    expect(updated.fawry_machine).toMatchObject({
      label: 'Visa terminal',
      enabled: false,
      cashier_enabled: true,
    });
    for (const code of CASH_ACCOUNT_KEYS.filter(
      (code) => code !== 'fawry_machine',
    ))
      expect(updated[code]).toEqual(original[code]);
    expect(original.fawry_machine.label).toBeNull();
  });
  it('keeps fixed identity and role invariants', () => {
    const original = defaultPaymentMethodSettings();
    const draft = {
      ...accountEditorDraft(),
      name: 'Rename',
      cashier_enabled: true,
      payment_enabled: false,
    };
    expect(
      updateBuiltInAccountSettings(original, 'store_cash', draft).store_cash,
    ).toMatchObject({ label: null, enabled: true, cashier_enabled: true });
    expect(
      updateBuiltInAccountSettings(original, 'store_safe', draft).store_safe,
    ).toMatchObject({ label: null, enabled: false, cashier_enabled: false });
    expect(() =>
      updateBuiltInAccountSettings(original, 'unknown', draft),
    ).toThrow();
  });
});
