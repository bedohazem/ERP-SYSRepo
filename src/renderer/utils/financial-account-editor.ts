import { isCashAccountKey } from '../../shared/cash-accounts';
import {
  normalizeFinancialAccountInput,
  type FinancialAccount,
  type FinancialAccountInput,
} from '../../shared/financial-account-registry';
import {
  normalizePaymentMethodSettings,
  type PaymentMethodSettings,
} from '../../shared/payment-method-settings';
import { EMPTY_TRANSFER_FEE_RULE } from '../../shared/transfer-fee-rules';

export function isFixedAccount(code: string) {
  return code === 'store_cash' || code === 'store_safe';
}

export function accountEditorDraft(
  row?: FinancialAccount,
): FinancialAccountInput {
  return {
    name: row?.name ?? '',
    kind: row?.kind ?? 'other',
    payment_enabled: row?.payment_enabled ?? true,
    cashier_enabled: row?.cashier_enabled ?? false,
    transfer_fee: { ...(row?.transfer_fee ?? EMPTY_TRANSFER_FEE_RULE) },
  };
}

export function updateBuiltInAccountSettings(
  settings: PaymentMethodSettings,
  code: string,
  value: FinancialAccountInput,
): PaymentMethodSettings {
  if (!isCashAccountKey(code)) throw new Error('الحساب المالي غير صحيح');
  const input = normalizeFinancialAccountInput(value);
  const previous = settings[code];
  return normalizePaymentMethodSettings({
    ...settings,
    [code]: {
      ...previous,
      label: isFixedAccount(code) ? previous.label : input.name,
      enabled:
        code === 'store_cash'
          ? true
          : (input.payment_enabled ?? previous.enabled),
      cashier_enabled:
        code === 'store_cash'
          ? true
          : code === 'store_safe'
            ? false
            : (input.cashier_enabled ?? previous.cashier_enabled),
      transfer_fee: input.transfer_fee,
    },
  });
}
