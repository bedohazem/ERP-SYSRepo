import { getDb } from '../db';
import {
  defaultPaymentMethodSettings,
  normalizePaymentMethodSettings,
  isConfiguredPaymentMethodEnabled,
  cashierCanUsePaymentAccount,
  PAYMENT_METHOD_SETTINGS_KEY,
  type PaymentMethodSettings,
  type PaymentMethodCatalog,
} from '../../../shared/payment-method-settings';
import { normalizeTransferFeeRule } from '../../../shared/transfer-fee-rules';

export function getPaymentMethodSettings(): PaymentMethodSettings {
  const row = getDb()
    .prepare('SELECT value FROM app_settings WHERE key=?')
    .get(PAYMENT_METHOD_SETTINGS_KEY) as { value: string } | undefined;
  return row === undefined
    ? defaultPaymentMethodSettings()
    : normalizePaymentMethodSettings(JSON.parse(row.value));
}
export function getPaymentMethodCatalog(): PaymentMethodCatalog {
  const settings: PaymentMethodCatalog = { ...getPaymentMethodSettings() };
  const rows = getDb()
    .prepare(
      'SELECT code,name,payment_enabled,cashier_enabled,transfer_fee_json FROM financial_accounts WHERE is_system=0 ORDER BY id',
    )
    .all() as Array<{
    code: string;
    name: string;
    payment_enabled: number;
    cashier_enabled: number;
    transfer_fee_json: string;
  }>;
  for (const row of rows)
    settings[row.code] = {
      enabled: row.payment_enabled === 1,
      label: row.name,
      cashier_enabled: row.cashier_enabled === 1,
      transfer_fee: normalizeTransferFeeRule(JSON.parse(row.transfer_fee_json)),
    };
  return settings;
}
export function savePaymentMethodSettings(
  input: unknown,
): PaymentMethodSettings {
  const settings = normalizePaymentMethodSettings(input);
  getDb()
    .prepare(
      'INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    .run(PAYMENT_METHOD_SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}
export function assertEnabledPaymentMethod(method: string): void {
  if (!isConfiguredPaymentMethodEnabled(method, getPaymentMethodCatalog()))
    throw new Error('وسيلة الدفع معطلة في الإعدادات؛ اختر وسيلة أخرى');
}
export function assertCashierAccountAccess(
  role: string,
  methods: readonly string[],
): void {
  if (role === 'admin') return;
  const settings = getPaymentMethodCatalog();
  for (const method of methods)
    if (!cashierCanUsePaymentAccount(settings, method))
      throw new Error('الحساب المالي متاح لمدير النظام فقط');
}
export function restrictedCashAccountCodes(): string[] {
  const settings = getPaymentMethodCatalog();
  return Object.keys(settings).filter(
    (code) => !cashierCanUsePaymentAccount(settings, code),
  );
}
