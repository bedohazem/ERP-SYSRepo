// ERP_FINANCIAL_ACCOUNT_REGISTRY_V22B
import {
  normalizeTransferFeeRule,
  type TransferFeeRule,
} from './transfer-fee-rules';

export const FINANCIAL_ACCOUNT_REGISTRY_BACKUP_KEY =
  'financial_account_registry_v1';
export const FINANCIAL_ACCOUNT_KINDS = [
  'cash',
  'safe',
  'bank',
  'wallet',
  'terminal',
  'other',
] as const;
export type FinancialAccountKind = (typeof FINANCIAL_ACCOUNT_KINDS)[number];
export const FINANCIAL_ACCOUNT_KIND_LABELS: Record<
  FinancialAccountKind,
  string
> = {
  cash: 'نقدية',
  safe: 'خزنة',
  bank: 'بنك',
  wallet: 'محفظة إلكترونية',
  terminal: 'ماكينة دفع',
  other: 'أخرى',
};
export const MAX_CUSTOM_FINANCIAL_ACCOUNTS = 200;
export type FinancialAccountInput = {
  name: string;
  kind: FinancialAccountKind;
  transfer_fee: TransferFeeRule;
  payment_enabled?: boolean;
  cashier_enabled?: boolean;
};
export type PendingFinancialAccount = FinancialAccountInput & { code: string };
export type FinancialAccount = {
  id: number;
  code: string;
  name: string;
  kind: FinancialAccountKind;
  is_system: boolean;
  status: 'system' | 'pending';
  payment_enabled?: boolean;
  cashier_enabled?: boolean;
  transfer_fee: TransferFeeRule | null;
};
function asObject(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('بيانات الحساب المالي غير صحيحة');
  return value as Record<string, unknown>;
}
export function isCustomFinancialAccountCode(value: unknown): value is string {
  return typeof value === 'string' && /^fa_[0-9a-f]{32}$/.test(value);
}
export function normalizeFinancialAccountInput(
  value: unknown,
): FinancialAccountInput {
  const input = asObject(value);
  if (
    Object.keys(input).some(
      (k) =>
        ![
          'name',
          'kind',
          'transfer_fee',
          'payment_enabled',
          'cashier_enabled',
        ].includes(k),
    )
  )
    throw new Error('حقول الحساب المالي غير مدعومة');
  if (
    typeof input.name !== 'string' ||
    Array.from(input.name).some((character) => {
      const code = character.charCodeAt(0);
      return (
        code <= 0x1f ||
        code === 0x7f ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
      );
    })
  )
    throw new Error('اسم الحساب المالي غير صحيح');
  const name = input.name.trim().normalize('NFC');
  if (!name || name.length > 60)
    throw new Error('اسم الحساب المالي مطلوب وبحد أقصى 60 حرفًا');
  const kind = FINANCIAL_ACCOUNT_KINDS.find((k) => k === input.kind);
  if (!kind) throw new Error('نوع الحساب المالي غير صحيح');
  const transfer_fee = normalizeTransferFeeRule(input.transfer_fee);
  if (
    input.payment_enabled !== undefined &&
    typeof input.payment_enabled !== 'boolean'
  )
    throw new Error('حالة وسيلة الدفع غير صحيحة');
  if (
    input.cashier_enabled !== undefined &&
    typeof input.cashier_enabled !== 'boolean'
  )
    throw new Error('صلاحية الحساب المالي غير صحيحة');
  return {
    name,
    kind,
    transfer_fee,
    ...(input.payment_enabled === undefined
      ? {}
      : { payment_enabled: input.payment_enabled }),
    ...(input.cashier_enabled === undefined
      ? {}
      : { cashier_enabled: input.cashier_enabled }),
  };
}
export function normalizePendingFinancialAccounts(
  value: unknown,
): PendingFinancialAccount[] {
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_FINANCIAL_ACCOUNTS)
    throw new Error('قائمة الحسابات المالية غير صحيحة');
  const codes = new Set<string>();
  const names = new Set<string>();
  return value.map((raw) => {
    const { code, ...input } = asObject(raw);
    if (!isCustomFinancialAccountCode(code) || codes.has(code))
      throw new Error('كود الحساب المالي غير صحيح أو مكرر');
    const account = normalizeFinancialAccountInput(input);
    const nameKey = account.name.toLowerCase();
    if (names.has(nameKey)) throw new Error('اسم الحساب المالي مكرر');
    codes.add(code);
    names.add(nameKey);
    return { code, ...account };
  });
}
export function parseFinancialAccountRegistryBackup(
  value: unknown,
): PendingFinancialAccount[] {
  if (typeof value !== 'string' || value.length > 100000)
    throw new Error('نسخة إعدادات الحسابات المالية غير صحيحة');
  return normalizePendingFinancialAccounts(JSON.parse(value));
}
