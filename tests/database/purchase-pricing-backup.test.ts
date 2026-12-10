import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  closeDb,
  getDb,
  getDbPath,
  resetDatabaseData,
} from '../../src/main/database/db';

import {
  createVerifiedDatabaseBackup,
  restoreVerifiedDatabase,
} from '../../src/main/database/database-backup';

import { buildSelectiveBackupPackage } from '../../src/main/database/selective-backup';

import { restoreSelectiveBackupPackage } from '../../src/main/database/selective-restore';

import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';

import {
  createPurchaseInvoice,
  getPurchaseInvoice,
} from '../../src/main/database/repositories/purchases.repo';

import { createSupplier } from '../../src/main/database/repositories/suppliers.repo';

import { getInventoryCostState } from '../../src/main/database/inventory-cost';

import { hasUnsafeStoredPurchaseDiscount } from '../../src/shared/purchase-legacy-guard';

const barcode = 'PACKAGE-BACKUP-001';

function seedPurchase() {
  createProduct({
    name: 'Package Backup Product',
    category_id: null,
    variants: [
      {
        barcode,
        size: 'M',
        color: 'Black',
        buy_price: 100,
        sell_price: 140,
        min_stock: 0,
        opening_qty: 0,
      },
    ],
  });

  const variant = getVariantByBarcode(barcode)!;

  const supplier = createSupplier({
    name: 'Package Backup Supplier',
  });

  const admin = getDb()
    .prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    .get() as { id: number };

  const purchase = createPurchaseInvoice({
    supplier_id: supplier.id,
    actor_id: admin.id,
    paid_amount: 0,
    items: [
      {
        variant_id: variant.variant_id,
        quantity: 3,
        unit_cost: 86.875,
        supplier_price: 1042.5,
        price_units: 12,
      },
    ],
  });

  expect(purchase.total_amount).toBe(260.63);

  return {
    purchaseId: purchase.purchaseId,
    supplierId: supplier.id,
    variantId: variant.variant_id,
    adminId: admin.id,
  };
}

function readSupplierBalance(supplierId: number) {
  const row = getDb()
    .prepare('SELECT balance FROM suppliers WHERE id = ?')
    .get(supplierId) as { balance: number };

  return row.balance;
}

function assertIntegrity() {
  expect(getDb().pragma('integrity_check', { simple: true })).toBe('ok');

  expect(getDb().pragma('foreign_key_check')).toEqual([]);
}

describe('purchase pricing backup and restore', () => {
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  it('preserves package pricing and financial values through full restore', async () => {
    const seeded = seedPurchase();

    const before = getPurchaseInvoice(seeded.purchaseId);

    const stockBefore = getInventoryCostState(getDb(), seeded.variantId);

    expect(stockBefore.stock).toBe(3);
    expect(stockBefore.inventory_value).toBe(260.63);
    expect(readSupplierBalance(seeded.supplierId)).toBe(260.63);

    const backupPath = path.join(
      path.dirname(getDbPath()),
      'package-pricing-' + Date.now() + '.db',
    );

    let safetyPath: string | null = null;

    try {
      await createVerifiedDatabaseBackup(backupPath);

      resetDatabaseData();

      expect(getVariantByBarcode(barcode)).toBeFalsy();

      const restored = await restoreVerifiedDatabase(backupPath);

      safetyPath = restored.safetyBackupPath;

      const after = getPurchaseInvoice(seeded.purchaseId);

      expect(after.items).toEqual(before.items);

      expect(after.items[0]).toMatchObject({
        quantity: 3,
        unit_cost: 86.875,
        supplier_price: 1042.5,
        price_units: 12,
        line_total: 260.63,
      });

      expect(getInventoryCostState(getDb(), seeded.variantId)).toEqual(
        stockBefore,
      );

      expect(readSupplierBalance(seeded.supplierId)).toBe(260.63);

      expect(
        hasUnsafeStoredPurchaseDiscount(
          after.purchase as Parameters<
            typeof hasUnsafeStoredPurchaseDiscount
          >[0],
          after.items,
        ),
      ).toBe(false);

      expect(
        getDb()
          .prepare('SELECT version FROM schema_migrations WHERE version = 46')
          .get(),
      ).toBeTruthy();

      assertIntegrity();
    } finally {
      fs.rmSync(backupPath, { force: true });

      if (safetyPath) {
        fs.rmSync(safetyPath, { force: true });
      }
    }
  }, 30_000);

  it('preserves stock value and supplier dues through selective restore', () => {
    const seeded = seedPurchase();

    const before = getInventoryCostState(getDb(), seeded.variantId);

    const sections = [
      'catalog_stock',
      'suppliers',
      'supplier_open_dues',
    ] as const;

    const backup = buildSelectiveBackupPackage({
      sections: [...sections],
      appVersion: 'purchase-pricing-test',
    });

    resetDatabaseData();

    const admin = getDb()
      .prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
      .get() as { id: number };

    restoreSelectiveBackupPackage(backup, sections, admin.id);

    const variant = getVariantByBarcode(barcode)!;

    const restored = getInventoryCostState(getDb(), variant.variant_id);

    expect(restored.stock).toBe(3);
    expect(restored.inventory_value).toBe(260.63);
    expect(restored.average_cost).toBe(before.average_cost);
    expect(restored.buy_price).toBe(86.875);

    expect(readSupplierBalance(seeded.supplierId)).toBe(260.63);

    const invoices = getDb()
      .prepare('SELECT status, remaining_amount FROM purchase_invoices')
      .all();

    expect(invoices).toEqual([
      {
        status: 'opening_balance',
        remaining_amount: 260.63,
      },
    ]);

    const originalItems = getDb()
      .prepare('SELECT COUNT(*) AS count FROM purchase_items')
      .get();

    expect(originalItems).toEqual({ count: 0 });

    assertIntegrity();
  }, 30_000);
});
