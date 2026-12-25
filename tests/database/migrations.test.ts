import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import {
  runDatabaseMigrations,
  type DatabaseMigration,
} from '../../src/main/database/migrations/migrations';

import { closeDb, getDb } from '../../src/main/database/db';

const memoryDatabases: Database.Database[] = [];

function createMemoryDatabase() {
  const database = new Database(':memory:');

  memoryDatabases.push(database);

  return database;
}

afterEach(() => {
  closeDb();

  while (memoryDatabases.length > 0) {
    const database = memoryDatabases.pop();

    try {
      database?.close();
    } catch {
      // ignore test cleanup failure
    }
  }
});

describe('database migrations', () => {
  it('runs migrations once and records them in order', () => {
    const database = createMemoryDatabase();

    const calls: string[] = [];

    const migrations: DatabaseMigration[] = [
      {
        version: 1,
        name: 'create-probe',

        up: (db) => {
          calls.push('v1');

          db.exec(`
            CREATE TABLE migration_probe (
              id INTEGER PRIMARY KEY,
              value TEXT
            );
          `);
        },
      },

      {
        version: 2,
        name: 'seed-probe',

        up: (db) => {
          calls.push('v2');

          db.prepare(
            `
            INSERT INTO migration_probe (
              id,
              value
            )

            VALUES (1, 'ok')
            `,
          ).run();
        },
      },
    ];

    runDatabaseMigrations(database, migrations);

    runDatabaseMigrations(database, migrations);

    expect(calls).toEqual(['v1', 'v2']);

    const rows = database
      .prepare(
        `
        SELECT
          version,
          name

        FROM schema_migrations

        ORDER BY version
        `,
      )
      .all();

    expect(rows).toEqual([
      {
        version: 1,
        name: 'create-probe',
      },
      {
        version: 2,
        name: 'seed-probe',
      },
    ]);

    const probe = database
      .prepare(
        `
        SELECT value

        FROM migration_probe

        WHERE id = 1
        `,
      )
      .get() as
      | {
          value: string;
        }
      | undefined;

    expect(probe?.value).toBe('ok');
  });

  it('rolls back a failed migration without recording its version', () => {
    const database = createMemoryDatabase();

    const migrations: DatabaseMigration[] = [
      {
        version: 1,
        name: 'valid',

        up: (db) => {
          db.exec(`
            CREATE TABLE valid_probe (
              id INTEGER PRIMARY KEY
            );
          `);
        },
      },

      {
        version: 2,
        name: 'broken',

        up: (db) => {
          db.exec(`
            CREATE TABLE rolled_back_probe (
              id INTEGER PRIMARY KEY
            );
          `);

          throw new Error('simulated migration failure');
        },
      },
    ];

    expect(() => runDatabaseMigrations(database, migrations)).toThrow(
      'simulated migration failure',
    );

    const versions = database
      .prepare(
        `
        SELECT version

        FROM schema_migrations

        ORDER BY version
        `,
      )
      .all() as Array<{
      version: number;
    }>;

    expect(versions.map((row) => row.version)).toEqual([1]);

    const rolledBackTable = database
      .prepare(
        `
        SELECT name

        FROM sqlite_master

        WHERE
          type = 'table'
          AND name =
            'rolled_back_probe'

        LIMIT 1
        `,
      )
      .get();

    expect(rolledBackTable).toBeUndefined();
  });

  it('rejects a non sequential migration plan', () => {
    const database = createMemoryDatabase();

    expect(() =>
      runDatabaseMigrations(database, [
        {
          version: 1,
          name: 'one',
          up: () => undefined,
        },

        {
          version: 3,
          name: 'three',
          up: () => undefined,
        },
      ]),
    ).toThrow('خطة ترقية قاعدة البيانات غير صحيحة');
  });

  it('indexes invoice print history by entity, id and action', () => {
    const db = getDb();

    const indexes = db
      .prepare("PRAGMA index_list('activity_logs')")
      .all() as Array<{ name: string }>;

    expect(indexes.map((index) => index.name)).toContain(
      'idx_activity_logs_sale_print_lookup',
    );

    const columns = db
      .prepare("PRAGMA index_info('idx_activity_logs_sale_print_lookup')")
      .all() as Array<{ name: string; seqno: number }>;

    expect(
      columns.sort((a, b) => a.seqno - b.seqno).map((column) => column.name),
    ).toEqual(['entity', 'entity_id', 'action']);
  });

  it('boots ERP with the latest schema before repositories run', () => {
    closeDb();

    const database = getDb();

    const migrations = database
      .prepare(
        `
        SELECT
          version,
          name

        FROM schema_migrations

        ORDER BY version
        `,
      )
      .all();

    expect(migrations).toEqual([
      {
        version: 1,
        name: 'legacy-current-schema',
      },
      {
        version: 2,
        name: 'purchase-return-schema',
      },
      {
        version: 3,
        name: 'purchase-corrections',
      },
      {
        version: 4,
        name: 'moving-weighted-average-cost',
      },
      {
        version: 5,
        name: 'user-custom-permissions',
      },
      {
        version: 6,

        name: 'multi-promotion-snapshots',
      },
      {
        version: 7,

        name: 'held-sales',
      },
      {
        version: 8,

        name: 'customer-credit-aging',
      },
      {
        version: 9,

        name: 'credit-terms-due-dates',
      },
      {
        version: 10,

        name: 'stock-movement-actors',
      },
      {
        version: 11,

        name: 'purchase-orders',
      },
      {
        version: 12,

        name: 'sale-product-price-discount-snapshot',
      },
      {
        version: 13,

        name: 'sale-product-discount-return-exchange-snapshots',
      },

      {
        version: 14,

        name: 'held-sale-price-snapshots',
      },

      {
        version: 15,

        name: 'cash-shift-business-date-snapshot',
      },

      {
        version: 16,

        name: 'expense-business-date-snapshot',
      },

      {
        version: 17,

        name: 'financial-operation-business-date-snapshots',
      },

      {
        version: 18,

        name: 'salespeople-and-sale-snapshots',
      },

      {
        version: 19,

        name: 'salesperson-monthly-targets',
      },

      {
        version: 20,

        name: 'held-sale-salesperson',
      },

      {
        version: 21,

        name: 'link-salespeople-to-users',
      },

      {
        version: 22,

        name: 'performance-query-indexes',
      },

      {
        version: 23,

        name: 'purchase-invoice-rounding-adjustments',
      },

      {
        version: 24,

        name: 'purchase-return-rounding-adjustments',
      },

      {
        version: 25,

        name: 'purchase-item-group-pricing',
      },

      {
        version: 26,

        name: 'sales-cost-value-snapshots',
      },

      {
        version: 27,

        name: 'supplier-payment-settlement-details',
      },

      {
        version: 28,

        name: 'purchase-return-settlement-details',
      },

      {
        version: 29,

        name: 'purchase-invoice-settlement-intent',
      },

      {
        version: 30,

        name: 'purchase-item-entered-unit-cost',
      },

      {
        version: 31,

        name: 'supplier-credit-allocations',
      },

      {
        version: 32,

        name: 'supplier-credit-allocation-corrections',
      },

      {
        version: 33,

        name: 'repair-legacy-supplier-credit-allocations',
      },

      {
        name: 'track-return-cancellation-outside-shift',
        version: 34,
      },

      {
        name: 'track-exchange-cancellation-outside-shift',
        version: 35,
      },

      {
        name: 'track-exchange-unit-promotion-discounts',
        version: 36,
      },

      {
        name: 'track-sale-cancellation-outside-shift',
        version: 37,
      },

      {
        name: 'track-purchase-return-cancellation-outside-shift',
        version: 38,
      },

      {
        name: 'track-discretionary-exchange-discounts',
        version: 39,
      },

      {
        name: 'index-sale-invoice-print-history',
        version: 40,
      },

      {
        name: 'supplier-account-credits',
        version: 41,
      },

      {
        name: 'reserve-product-variant-barcode-history',
        version: 42,
      },
      {
        name: 'purchase-return-cost-adjustments',
        version: 43,
      },
      {
        name: 'purchase-return-actual-inventory-cost',
        version: 44,
      },
      {
        name: 'track-inventory-reversal-cost-adjustments',
        version: 45,
      },
      { name: 'purchase-item-price-basis', version: 46 },
      {
        name: 'sale-return-and-exchange-corrections',
        version: 47,
      },
      { name: 'supplier-payment-transfer-fees', version: 48 },
      { name: 'purchase-and-advance-transfer-fees', version: 49 },
      { name: 'financial-account-registry', version: 50 },
      { name: 'financial-account-cash-ledger', version: 51 },
      { name: 'financial-account-payment-catalog', version: 52 },
      { name: 'expense-transfer-fee-links', version: 53 },
      { name: 'liability-payment-transfer-fee-links', version: 54 },
      { name: 'cash-transfer-fee-links', version: 55 },
    ]);

    const expectedColumns = [
      ['financial_accounts', 'code'],
      ['financial_accounts', 'status'],
      ['purchase_items', 'supplier_price'],
      ['purchase_items', 'price_units'],
      ['sale_returns', 'replacement_return_id'],
      ['sale_exchanges', 'replacement_exchange_id'],
      ['supplier_payment_batches', 'transfer_fee_expense_id'],
      ['purchase_invoices', 'transfer_fee_expense_id'],
      ['supplier_account_credits', 'transfer_fee_expense_id'],
      ['expenses', 'transfer_fee_expense_id'],
      ['purchase_returns', 'cost_adjustment'],
      ['purchase_return_items', 'inventory_cost'],
      ['stock_movements', 'reversal_cost_adjustment'],
      ['stock_movements', 'reversal_business_date'],
    ] as const;

    for (const [table, column] of expectedColumns) {
      const columns = database
        .prepare(`PRAGMA table_info(${table})`)
        .all() as Array<{ name: string }>;

      expect(columns.map((item) => item.name)).toContain(column);
    }

    const performanceIndexes = database
      .prepare(
        `
          SELECT name

          FROM sqlite_master

          WHERE type = 'index'
        `,
      )
      .all() as Array<{
      name: string;
    }>;

    const performanceIndexNames = performanceIndexes.map((row) => row.name);

    expect(performanceIndexNames).toEqual(
      expect.arrayContaining([
        'idx_product_variants_product_active',
        'idx_stock_reversal_business_date',

        'idx_sale_items_sale_id',
        'idx_sales_customer_active_created',
        'idx_sale_returns_original_active',

        'idx_sale_return_items_return_id',

        'idx_sale_exchanges_original_active',

        'idx_customer_payments_sale_id',

        'idx_customer_payment_batches_sale_id',

        'idx_purchase_items_purchase_id',

        'idx_purchase_items_variant_id',

        'idx_activity_logs_action_id',

        'idx_activity_logs_entity_id',

        'idx_activity_logs_user_id',
      ]),
    );

    const userPermissionColumns = database
      .prepare(
        `
      PRAGMA table_info(
        user_permissions
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(userPermissionColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'user_id',
        'permission',
        'allowed',
        'updated_at',
      ]),
    );

    const purchaseReturnColumns = database
      .prepare(
        `
        PRAGMA table_info(
          purchase_returns
        )
        `,
      )
      .all() as Array<{
      name: string;
    }>;

    const purchaseInvoiceColumns = database
      .prepare(
        `
          PRAGMA table_info(
            purchase_invoices
          )
          `,
      )
      .all() as Array<{
      name: string;
    }>;

    const purchaseItemColumns = database
      .prepare(
        `
      PRAGMA table_info(
        purchase_items
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    const supplierPaymentBatchColumns = database
      .prepare(
        `
    PRAGMA table_info(
      supplier_payment_batches
    )
    `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(supplierPaymentBatchColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'amount',
        'cash_amount',
        'rounding_adjustment',
        'settle_full_balance',
        'business_date',
      ]),
    );

    expect(purchaseReturnColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'exact_total_amount',
        'rounding_adjustment',
        'credit_amount',
        'settle_cash_refund',
      ]),
    );

    expect(purchaseInvoiceColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'exact_total_amount',
        'rounding_adjustment',
        'settle_full_balance',
      ]),
    );

    const purchaseItemColumnNames = purchaseItemColumns.map(
      (column) => column.name,
    );

    expect(purchaseItemColumnNames).not.toContain('entered_unit_cost');

    expect(purchaseItemColumnNames).not.toContain('pricing_base_quantity');

    expect(purchaseItemColumnNames).not.toContain('pricing_base_amount');

    expect(purchaseInvoiceColumns.map((column) => column.name)).toContain(
      'business_date',
    );

    expect(purchaseInvoiceColumns.map((column) => column.name)).toContain(
      'due_date',
    );

    const columnNames = purchaseReturnColumns.map((column) => column.name);

    expect(columnNames).toEqual(
      expect.arrayContaining([
        'purchase_id',
        'supplier_id',
        'total_amount',
        'debt_reduction_amount',
        'cash_refund_amount',
        'refund_payment_method',
        'refund_mode',
        'shift_id',
        'cancelled_at',
        'cancelled_by',
        'cancel_reason',
        'cancelled_shift_id',
        'replacement_return_id',
      ]),
    );

    const variantColumns = database
      .prepare(
        `
      PRAGMA table_info(
        product_variants
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(variantColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['average_cost', 'inventory_value']),
    );

    const stockMovementColumns = database
      .prepare(
        `
      PRAGMA table_info(
        stock_movements
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(stockMovementColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['unit_cost', 'cost_value', 'created_by']),
    );

    const stockMovementIndexes = database
      .prepare(
        `
        PRAGMA index_list(
          stock_movements
        )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(stockMovementIndexes.map((index) => index.name)).toContain(
      'idx_stock_movements_created_by',
    );

    const heldSaleColumns = database
      .prepare(
        `
      PRAGMA table_info(
        held_sales
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(heldSaleColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'id',
        'user_id',
        'customer_id',
        'title',
        'discount_type',
        'discount_value',
        'notes',
        'created_at',
        'updated_at',
      ]),
    );

    const heldSaleItemColumns = database
      .prepare(
        `
      PRAGMA table_info(
        held_sale_items
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(heldSaleItemColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'id',
        'held_sale_id',
        'variant_id',
        'quantity',
        'unit_price',
        'list_unit_price',
        'position',
      ]),
    );

    const customerColumns = database
      .prepare(
        `
      PRAGMA table_info(
        customers
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(customerColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['credit_limit', 'credit_days']),
    );

    const supplierColumns = database
      .prepare(
        `
      PRAGMA table_info(
        suppliers
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(supplierColumns.map((column) => column.name)).toContain(
      'credit_days',
    );

    const saleColumns = database
      .prepare(
        `
      PRAGMA table_info(
        sales
      )
      `,
      )
      .all() as Array<{
      name: string;
    }>;

    expect(saleColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'credit_limit_at_sale',
        'customer_balance_before',
        'credit_limit_override_approved_by',
        'due_date',
      ]),
    );
  }, 30_000);
});
