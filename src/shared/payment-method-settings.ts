import {
  CASH_ACCOUNT_KEYS,
  CASH_ACCOUNT_LABELS,
  isCashAccountKey,
  resolveCashAccountKey,
  type CashAccountKey,
} from './cash-accounts';
import {
  normalizeTransferFeeRule,
  type TransferFeeRule,
} from './transfer-fee-rules';

// ERP_PAYMENT_CATALOG_V22D: fixed system preferences remain portable; custom definitions come from the account registry.
export const PAYMENT_METHOD_SETTINGS_KEY = 'payment_method_settings_v1';
export type PaymentMethodPreference = {
  enabled: boolean;
  label: string | null;
  transfer_fee?: TransferFeeRule;
  cashier_enabled?: boolean;
};
export type PaymentMethodSettings = Record<
  CashAccountKey,
  PaymentMethodPreference
>;
export type PaymentMethodCatalog = PaymentMethodSettings &
  Record<string, PaymentMethodPreference>;
export function defaultPaymentMethodSettings(): PaymentMethodSettings {
  return Object.fromEntries(
    CASH_ACCOUNT_KEYS.map((key) => [key, { enabled: true, label: null }]),
  ) as PaymentMethodSettings;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('إعدادات وسائل الدفع غير صحيحة');
  return value as Record<string, unknown>;
}
export function normalizePaymentMethodSettings(
  value: unknown,
): PaymentMethodSettings {
  const input = record(value);
  if (
    Object.keys(input).length !== CASH_ACCOUNT_KEYS.length ||
    Object.keys(input).some((key) => !isCashAccountKey(key))
  )
    throw new Error('يجب تحديد إعدادات جميع الحسابات المالية المعروفة');
  const output = defaultPaymentMethodSettings();
  for (const key of CASH_ACCOUNT_KEYS) {
    const item = record(input[key]);
    if (
      typeof item.enabled !== 'boolean' ||
      (item.label !== null && typeof item.label !== 'string')
    )
      throw new Error('بيانات وسيلة الدفع غير صحيحة');
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (
      label.length > 60 ||
      Array.from(label).some((char) => {
        const c = char.charCodeAt(0);
        return (
          c < 32 ||
          c === 127 ||
          (c >= 0x202a && c <= 0x202e) ||
          (c >= 0x2066 && c <= 0x2069)
        );
      })
    )
      throw new Error('اسم وسيلة الدفع غير صحيح');
    if (key === 'store_cash' && !item.enabled)
      throw new Error('درج المحل حساب أساسي ولا يمكن تعطيله');
    const cashier = item.cashier_enabled;
    if (cashier !== undefined && typeof cashier !== 'boolean')
      throw new Error('صلاحية وسيلة الدفع غير صحيحة');
    if (
      (key === 'store_cash' && cashier === false) ||
      (key === 'store_safe' && cashier === true)
    )
      throw new Error('لا يمكن تغيير صلاحية الحساب الأساسي');
    output[key] = {
      enabled: item.enabled,
      label: label || null,
      ...(item.transfer_fee === undefined
        ? {}
        : { transfer_fee: normalizeTransferFeeRule(item.transfer_fee) }),
      ...(cashier === undefined ? {} : { cashier_enabled: cashier }),
    };
  }
  return output;
}
const LEGACY_METHODS = ['cash', 'card', 'wallet', 'bank', 'bank_transfer'];
export function paymentMethodAccountCode(method: string): string | undefined {
  if (isCashAccountKey(method) || LEGACY_METHODS.includes(method))
    return resolveCashAccountKey(method);
  if (/^fa_[0-9a-f]{32}$/.test(method)) return method;
  return undefined;
}
export function getPaymentPreference(
  settings: PaymentMethodSettings,
  method: string,
): PaymentMethodPreference | undefined {
  const key = paymentMethodAccountCode(method);
  if (!key || !Object.prototype.hasOwnProperty.call(settings, key))
    return undefined;
  return (settings as PaymentMethodCatalog)[key];
}
export function isConfiguredPaymentMethodEnabled(
  method: string,
  settings: PaymentMethodSettings,
): boolean {
  return getPaymentPreference(settings, method)?.enabled === true;
}
export function cashierCanUsePaymentAccount(
  settings: PaymentMethodSettings,
  method: string,
): boolean {
  const code = paymentMethodAccountCode(method);
  if (code === 'store_cash') return true;
  if (code === 'store_safe') return false;
  const preference = getPaymentPreference(settings, method);
  if (!preference) return false;
  return isCashAccountKey(code)
    ? preference.cashier_enabled !== false
    : preference.cashier_enabled === true;
}
export function configuredAccountLabel(
  settings: PaymentMethodSettings,
  method?: string | null,
): string | undefined {
  if (!method) return undefined;
  const key = paymentMethodAccountCode(method);
  if (!key) return undefined;
  return (
    getPaymentPreference(settings, method)?.label ||
    (isCashAccountKey(key) ? CASH_ACCOUNT_LABELS[key] : undefined)
  );
}
export function paymentAccountOptions(
  settings: PaymentMethodSettings,
  role: string | undefined,
  family: 'cash' | 'customer' = 'cash',
): Array<{ value: string; label: string }> {
  const aliases: Record<CashAccountKey, string> = {
    store_cash: 'cash',
    store_safe: 'store_safe',
    owner_cash: 'owner_cash',
    owner_bank: 'bank_transfer',
    owner_vodafone: 'wallet',
    fawry_machine: 'card',
  };
  return Object.keys(settings).flatMap((code) => {
    if (
      !paymentMethodAccountCode(code) ||
      (!isCashAccountKey(code) && !code.startsWith('fa_'))
    )
      return [];
    if (role !== 'admin' && !cashierCanUsePaymentAccount(settings, code))
      return [];
    const value =
      family === 'customer' && isCashAccountKey(code) ? aliases[code] : code;
    return [{ value, label: configuredAccountLabel(settings, code) || code }];
  });
}
/*
 * الحساب المفتوح يستقبل فلوس جديدة.
 * درج المحل والخزنة الآمنة حسابات ثابتة: "الخزنة فقط" تمنع
 * الدفع من الخزنة الآمنة ولا تمنع الإيداع فيها.
 */
export function isFinancialAccountOpen(
  settings: PaymentMethodSettings,
  method: string,
): boolean {
  const code = paymentMethodAccountCode(method);
  return (
    code === 'store_cash' ||
    code === 'store_safe' ||
    isConfiguredPaymentMethodEnabled(method, settings)
  );
}
/*
 * current: حساب معطل يظل قابلًا للاختيار، مثل حساب العملية
 * الأصلي عند تعديلها أو حساب فيه رصيد عند السحب منه.
 * retain: القيمة المختارة حاليًا؛ تظهر معطلة ليختار المستخدم غيرها.
 */
export function configuredPaymentOptions<
  T extends { value: string; label: string },
>(
  options: readonly T[],
  settings: PaymentMethodSettings,
  config: { retain?: readonly string[]; current?: readonly string[] } = {},
): Array<T & { disabled: boolean }> {
  const includes = (values: readonly string[] | undefined, value: string) =>
    values?.some(
      (item) =>
        paymentMethodAccountCode(item) === paymentMethodAccountCode(value),
    ) === true;
  return options.flatMap<T & { disabled: boolean }>((option) => {
    const preference = getPaymentPreference(settings, option.value);
    if (!preference) return [];
    const label = preference.label ?? option.label;
    if (preference.enabled) return [{ ...option, label, disabled: false }];
    if (includes(config.current, option.value)) {
      const open = isFinancialAccountOpen(settings, option.value);
      return [
        {
          ...option,
          label: open ? label : label + ' (معطل)',
          disabled: false,
        },
      ];
    }
    if (!includes(config.retain, option.value)) return [];
    return [
      {
        ...option,
        label: label + ' (معطلة — اختر وسيلة أخرى)',
        disabled: true,
      },
    ];
  });
}
