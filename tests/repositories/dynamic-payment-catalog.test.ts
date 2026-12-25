import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createPendingFinancialAccount,
  updatePendingFinancialAccount,
  listFinancialAccounts,
} from '../../src/main/database/repositories/financial-accounts.repo';
import {
  assertEnabledPaymentMethod,
  getPaymentMethodCatalog,
  restrictedCashAccountCodes,
  savePaymentMethodSettings,
} from '../../src/main/database/repositories/payment-method-settings.repo';
import {
  createCashMovement,
  getCashSummary,
} from '../../src/main/database/repositories/cash.repo';
import {
  resolveFinancialOperationShift,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';
import {
  createUser,
  findUserByUsername,
} from '../../src/main/database/repositories/user.repo';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  createSale,
  cancelSaleInvoice,
  listSales,
  getSaleReceipt,
  createSaleReturn,
} from '../../src/main/database/repositories/sales.repo';
import { buildSelectiveBackupPackage } from '../../src/main/database/selective-backup';
import { previewSaleReturnCorrection } from '../../src/main/database/repositories/sales-correction-preview.repo';
import { restoreSelectiveBackupPackage } from '../../src/main/database/selective-restore';
import {
  EMPTY_TRANSFER_FEE_RULE,
  configuredTransferFee,
} from '../../src/shared/transfer-fee-rules';
import {
  defaultPaymentMethodSettings,
  PAYMENT_METHOD_SETTINGS_KEY,
} from '../../src/shared/payment-method-settings';
const admin = () => findUserByUsername('admin')!.id;
const input = {
  name: 'Visa independent',
  kind: 'terminal' as const,
  transfer_fee: { ...EMPTY_TRANSFER_FEE_RULE, percent: 1 },
  payment_enabled: true,
  cashier_enabled: false,
};
const balance = (code: string) =>
  getCashSummary({ payment_method: code }).balance;
function clearSettings() {
  getDb()
    .prepare('DELETE FROM app_settings WHERE key=?')
    .run(PAYMENT_METHOD_SETTINGS_KEY);
}
describe('V22D dynamic financial payments', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
    clearSettings();
  }, 30000);
  afterAll(() => {
    clearSettings();
    closeDb();
  });
  it('posts and reverses an independent card sale without touching the Fawry ledger', () => {
    const account = createPendingFinancialAccount(input);
    expect(
      configuredTransferFee(getPaymentMethodCatalog(), account.code, 200),
    ).toBe(2);
    createProduct({
      name: 'Card catalog product',
      category_id: null,
      variants: [
        {
          barcode: 'CATALOG001',
          size: 'M',
          color: 'Black',
          buy_price: 80,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 2,
        },
      ],
    });
    const variant = getVariantByBarcode('CATALOG001')!;
    const sale = createSale({
      user_id: admin(),
      customer_id: null,
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      change_amount: 0,
      payment_method: account.code,
      paid: 150,
      items: [
        {
          variant_id: Number(variant.variant_id),
          product_name: String(variant.product_name),
          barcode: 'CATALOG001',
          size: 'M',
          color: 'Black',
          quantity: 1,
          unit_price: 150,
        },
      ],
    });
    expect(balance(account.code)).toBe(150);
    expect(balance('fawry_machine')).toBe(0);
    expect(
      listSales({ payment_method: account.code }).rows.some(
        (row: { id: number }) => Number(row.id) === sale.saleId,
      ),
    ).toBe(true);
    expect(getSaleReceipt(sale.saleId)).toBeDefined();
    updatePendingFinancialAccount(account.code, {
      ...input,
      payment_enabled: false,
    });
    expect(() => assertEnabledPaymentMethod(account.code)).toThrow();
    cancelSaleInvoice({
      sale_id: sale.saleId,
      actor_id: admin(),
      reason: 'Catalog regression cancellation',
    });
    expect(balance(account.code)).toBe(0);
    expect(balance('fawry_machine')).toBe(0);
  });
  it('never exposes restricted system or custom balances in cashier correction previews', () => {
    const cashier = createUser(
      'Preview Cashier',
      'v22e_preview_cashier',
      'Cashier1234',
      'cashier',
    );
    const privateAccount = createPendingFinancialAccount(input);
    const methods = defaultPaymentMethodSettings();
    methods.owner_bank.cashier_enabled = false;
    savePaymentMethodSettings(methods);
    for (const payment_method of [
      'store_safe',
      'owner_bank',
      privateAccount.code,
    ]) {
      // Seed balances using the same audited manual-deposit reference as the real cash IPC.
      createCashMovement({
        type: 'deposit',
        direction: 'in',
        amount: 999,
        payment_method,
        created_by: admin(),
        reference_type: 'manual',
      });
      expect(balance(payment_method)).toBe(999);
    }
    openCashShift({ opening_counted_amount: 0, opened_by: cashier.id });
    createProduct({
      name: 'Preview privacy product',
      category_id: null,
      variants: [
        {
          barcode: 'V22E-PREVIEW',
          size: 'M',
          color: 'Black',
          buy_price: 80,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 2,
        },
      ],
    });
    const variant = getVariantByBarcode('V22E-PREVIEW')!;
    const sale = createSale({
      user_id: cashier.id,
      customer_id: null,
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      change_amount: 0,
      payment_method: 'cash',
      paid: 300,
      items: [
        {
          variant_id: Number(variant.variant_id),
          product_name: String(variant.product_name),
          barcode: 'V22E-PREVIEW',
          size: 'M',
          color: 'Black',
          quantity: 2,
          unit_price: 150,
        },
      ],
    });
    const receipt = getSaleReceipt(sale.saleId)!;
    const item = {
      sale_item_id: Number((receipt.items[0] as { id: number }).id),
      variant_id: Number(variant.variant_id),
      quantity: 1,
    };
    const original = createSaleReturn({
      original_sale_id: sale.saleId,
      user_id: cashier.id,
      refund_payment_method: 'store_cash',
      items: [item],
    });
    const before = getDb()
      .prepare('SELECT * FROM cash_movements ORDER BY id')
      .all();
    const preview = previewSaleReturnCorrection({
      return_id: original.returnId,
      actor_id: cashier.id,
      edit_reason: 'Preview privacy regression',
      refund_payment_method: 'store_cash',
      items: [{ ...item, quantity: 2 }],
    });
    const codes = preview.cash_accounts.map((row) => row.account);
    expect(codes).toContain('store_cash');
    expect(codes).not.toContain('store_safe');
    expect(codes).not.toContain('owner_bank');
    expect(codes).not.toContain(privateAccount.code);
    expect(
      preview.cash_accounts.find((row) => row.account === 'store_cash')?.delta,
    ).toBe(-150);
    expect(
      getDb().prepare('SELECT * FROM cash_movements ORDER BY id').all(),
    ).toEqual(before);
  });
  it('allows cashier use only with explicit access and an open shift; preserves settings and balances in portable backups', () => {
    const cashier = createUser(
      'Catalog Cashier',
      'catalog_cashier',
      'Cashier1234',
      'cashier',
    );
    const account = createPendingFinancialAccount(input);
    expect(restrictedCashAccountCodes()).toContain(account.code);
    expect(() =>
      resolveFinancialOperationShift(cashier.id, [account.code]),
    ).toThrow();
    updatePendingFinancialAccount(account.code, {
      ...input,
      cashier_enabled: true,
    });
    expect(restrictedCashAccountCodes()).not.toContain(account.code);
    expect(() =>
      resolveFinancialOperationShift(cashier.id, [account.code]),
    ).toThrow();
    const shift = openCashShift({
      opening_counted_amount: 0,
      opened_by: cashier.id,
    });
    const actual = resolveFinancialOperationShift(cashier.id, [account.code]);
    expect(actual).not.toBeNull();
    expect(shift).toBeDefined();
    createCashMovement({
      type: 'deposit',
      direction: 'in',
      amount: 50,
      payment_method: account.code,
      reference_type: 'manual',
      created_by: cashier.id,
      shift_id: actual!.id,
    });
    expect(balance(account.code)).toBe(50);
    const settings = defaultPaymentMethodSettings();
    settings.owner_bank = {
      enabled: true,
      label: 'Bank named',
      cashier_enabled: false,
    };
    savePaymentMethodSettings(settings);
    expect(() =>
      resolveFinancialOperationShift(cashier.id, ['owner_bank']),
    ).toThrow();
    const backup = buildSelectiveBackupPackage({
      sections: ['account_opening_balances', 'store_settings'],
      appVersion: '3.3.4',
    });
    resetDatabaseData();
    clearSettings();
    restoreSelectiveBackupPackage(
      backup,
      ['account_opening_balances', 'store_settings'],
      admin(),
    );
    expect(
      listFinancialAccounts().find((row) => row.code === account.code),
    ).toMatchObject({
      payment_enabled: true,
      cashier_enabled: true,
      name: account.name,
    });
    expect(balance(account.code)).toBe(50);
    expect(restrictedCashAccountCodes()).toContain('owner_bank');
  });
});
