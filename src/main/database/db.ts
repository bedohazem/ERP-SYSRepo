import {
  initializeFinancialAccountRegistry,
  enableFinancialAccountCashLedger,
  allowTransferFeesOnDisabledAccounts,
  enableFinancialAccountPayments,
} from './financial-accounts-schema';
import Database from 'better-sqlite3';
import path from 'node:path';
import { app } from 'electron';
import { hashPassword } from '../security/password';
import { runDatabaseMigrations } from './migrations/migrations';
import { isTestAdminSeedAllowed } from '../test-runtime';
import { getStoredTimestampBusinessDate } from '../../shared/business-time';

let db: Database.Database;

export function getDbPath(): string {
  return path.join(app.getPath('userData'), 'erp.db');
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = undefined as unknown as Database.Database;
  }
}

export function repairLegacySupplierCreditAllocations(
  database: Database.Database,
) {
  const EPSILON = 0.000000001;

  const normalize = (value: number) => (Math.abs(value) <= EPSILON ? 0 : value);

  const supplierRows = database
    .prepare(
      `
      SELECT DISTINCT
        pr.supplier_id

      FROM purchase_returns pr

      WHERE
        pr.cancelled_at IS NULL

        AND IFNULL(
          pr.credit_amount,
          0
        ) > ?

        AND EXISTS (
          SELECT 1

          FROM purchase_invoices pi

          WHERE
            pi.supplier_id = pr.supplier_id

            AND IFNULL(
              pi.status,
              'active'
            ) != 'cancelled'

            AND IFNULL(
              pi.remaining_amount,
              0
            ) > ?
        )

      ORDER BY pr.supplier_id ASC
      `,
    )
    .all(EPSILON, EPSILON) as Array<{
    supplier_id: number;
  }>;

  const getCredits = database.prepare(
    `
    SELECT
      pr.id,

      IFNULL(
        pr.credit_amount,
        0
      ) AS credit_amount,

      IFNULL(
        (
          SELECT SUM(
            sca.amount
          )

          FROM supplier_credit_allocations sca

          WHERE
            sca.return_id = pr.id

            AND sca.cancelled_at
              IS NULL
        ),
        0
      ) AS allocated_amount

    FROM purchase_returns pr

    WHERE
      pr.supplier_id = ?

      AND pr.cancelled_at
        IS NULL

      AND IFNULL(
        pr.credit_amount,
        0
      ) > ?

    ORDER BY
      datetime(pr.created_at) ASC,
      pr.id ASC
    `,
  );

  const getOpenPurchases = database.prepare(
    `
    SELECT
      id,
      total_amount,
      paid_amount,
      remaining_amount

    FROM purchase_invoices

    WHERE
      supplier_id = ?

      AND IFNULL(
        status,
        'active'
      ) != 'cancelled'

      AND IFNULL(
        remaining_amount,
        0
      ) > ?

    ORDER BY id ASC
    `,
  );

  const insertAllocation = database.prepare(
    `
    INSERT INTO supplier_credit_allocations (
      supplier_id,
      return_id,
      purchase_id,
      amount
    )

    VALUES (?, ?, ?, ?)
    `,
  );

  const updatePurchase = database.prepare(
    `
    UPDATE purchase_invoices

    SET
      paid_amount = ?,

      remaining_amount = ?,

      payment_status = ?

    WHERE id = ?
    `,
  );

  const getSupplierBalanceParts = database.prepare(
    `
    SELECT
      IFNULL(
        (
          SELECT SUM(
            CASE
              WHEN
                IFNULL(
                  pi.status,
                  'active'
                ) != 'cancelled'

                AND IFNULL(
                  pi.remaining_amount,
                  0
                ) > ?

              THEN pi.remaining_amount

              ELSE 0
            END
          )

          FROM purchase_invoices pi

          WHERE pi.supplier_id = ?
        ),
        0
      ) AS open_debt,

      IFNULL(
        (
          SELECT SUM(
            MAX(
              0,

              IFNULL(
                pr.credit_amount,
                0
              )

              -

              IFNULL(
                (
                  SELECT SUM(
                    sca.amount
                  )

                  FROM supplier_credit_allocations sca

                  WHERE
                    sca.return_id = pr.id

                    AND sca.cancelled_at
                      IS NULL
                ),
                0
              )
            )
          )

          FROM purchase_returns pr

          WHERE
            pr.supplier_id = ?

            AND pr.cancelled_at
              IS NULL
        ),
        0
      ) AS available_credit
    `,
  );

  const updateSupplierBalance = database.prepare(
    `
    UPDATE suppliers

    SET
      balance = ?,

      updated_at =
        CURRENT_TIMESTAMP

    WHERE id = ?
    `,
  );

  let repairedPurchases = 0;

  let allocatedAmount = 0;

  for (const supplierRow of supplierRows) {
    const supplierId = Number(supplierRow.supplier_id);

    const credits = (
      getCredits.all(supplierId, EPSILON) as Array<{
        id: number;
        credit_amount: number;
        allocated_amount: number;
      }>
    )
      .map((row) => ({
        id: Number(row.id),

        available: normalize(
          Math.max(
            0,

            Number(row.credit_amount || 0) - Number(row.allocated_amount || 0),
          ),
        ),
      }))
      .filter((row) => row.available > EPSILON);

    if (credits.length === 0) {
      continue;
    }

    const purchases = getOpenPurchases.all(supplierId, EPSILON) as Array<{
      id: number;
      total_amount: number;
      paid_amount: number;
      remaining_amount: number;
    }>;

    let creditIndex = 0;

    for (const purchase of purchases) {
      let purchaseRemaining = normalize(
        Math.max(0, Number(purchase.remaining_amount || 0)),
      );

      if (purchaseRemaining <= EPSILON) {
        continue;
      }

      let invoiceAllocated = 0;

      while (purchaseRemaining > EPSILON && creditIndex < credits.length) {
        const credit = credits[creditIndex];

        if (credit.available <= EPSILON) {
          creditIndex += 1;

          continue;
        }

        const allocation = normalize(
          Math.min(purchaseRemaining, credit.available),
        );

        if (allocation <= EPSILON) {
          break;
        }

        insertAllocation.run(
          supplierId,

          credit.id,

          Number(purchase.id),

          allocation,
        );

        credit.available = normalize(
          Math.max(0, credit.available - allocation),
        );

        purchaseRemaining = normalize(
          Math.max(0, purchaseRemaining - allocation),
        );

        invoiceAllocated = normalize(invoiceAllocated + allocation);

        allocatedAmount = normalize(allocatedAmount + allocation);

        if (credit.available <= EPSILON) {
          creditIndex += 1;
        }
      }

      if (invoiceAllocated <= EPSILON) {
        continue;
      }

      const newPaidAmount = normalize(
        Number(purchase.paid_amount || 0) + invoiceAllocated,
      );

      const paymentStatus =
        purchaseRemaining <= EPSILON
          ? 'paid'
          : newPaidAmount > EPSILON
            ? 'partial'
            : 'unpaid';

      updatePurchase.run(
        newPaidAmount,

        purchaseRemaining,

        paymentStatus,

        Number(purchase.id),
      );

      repairedPurchases += 1;
    }

    const balanceParts = getSupplierBalanceParts.get(
      EPSILON,

      supplierId,

      supplierId,
    ) as {
      open_debt: number;
      available_credit: number;
    };

    const supplierBalance = normalize(
      Number(balanceParts?.open_debt || 0) -
        Number(balanceParts?.available_credit || 0),
    );

    updateSupplierBalance.run(
      supplierBalance,

      supplierId,
    );
  }

  return {
    repaired_purchases: repairedPurchases,

    allocated_amount: allocatedAmount,
  };
}

function repairLegacyFirstShiftOpeningTransfer(db: Database.Database) {
  const firstShift = db
    .prepare(
      `
      SELECT id
      FROM cash_shifts
      ORDER BY id ASC
      LIMIT 1
      `,
    )
    .get() as
    | {
        id: number;
      }
    | undefined;

  if (!firstShift) {
    return;
  }

  const badMovement = db
    .prepare(
      `
      SELECT
        id,
        amount,
        created_by,
        business_date,
        created_at,
        shift_id

      FROM cash_movements

      WHERE shift_id = ?
        AND reference_id = ?
        AND type = 'shift_adjustment'
        AND direction = 'out'
        AND payment_method = 'store_cash'
        AND reference_type =
          'cash_shift_opening_reconcile'
        AND cancelled_at IS NULL

      ORDER BY id ASC
      LIMIT 1
      `,
    )
    .get(firstShift.id, firstShift.id) as
    | {
        id: number;
        amount: number;
        created_by: number | null;
        business_date: string | null;
        created_at: string | null;
        shift_id: number;
      }
    | undefined;

  if (!badMovement || Number(badMovement.amount || 0) <= 0) {
    return;
  }

  const tx = db.transaction(() => {
    const safeMovementExists = db
      .prepare(
        `
        SELECT id

        FROM cash_movements

        WHERE
          reference_id = ?
          AND reference_type =
            'cash_shift_safe_transfer'
          AND payment_method =
            'store_safe'
          AND direction = 'in'
          AND cancelled_at IS NULL

        LIMIT 1
        `,
      )
      .get(badMovement.id);

    /*
     * الحركة القديمة لم تكن سحبًا حقيقيًا.
     * كانت في الحقيقة نقلًا من الدرج
     * إلى الخزنة الآمنة.
     */
    db.prepare(
      `
      UPDATE cash_movements

      SET
        type = 'transfer',

        reference_type =
          'cash_shift_safe_transfer',

        notes = ?

      WHERE id = ?
      `,
    ).run(
      `تصحيح ترحيل الرصيد السابق عند فتح أول شفت #${firstShift.id} إلى الخزنة الآمنة`,
      badMovement.id,
    );

    if (!safeMovementExists) {
      db.prepare(
        `
        INSERT INTO cash_movements (
          type,
          amount,
          direction,
          payment_method,

          reference_id,
          reference_type,

          notes,

          created_by,
          business_date,
          shift_id,
          created_at
        )

        VALUES (
          'transfer',
          ?,
          'in',
          'store_safe',

          ?,
          'cash_shift_safe_transfer',

          ?,

          ?,
          ?,
          ?,
          ?
        )
        `,
      ).run(
        Number(badMovement.amount),

        badMovement.id,

        `تصحيح ترحيل الرصيد السابق عند فتح أول شفت #${firstShift.id} إلى الخزنة الآمنة`,

        badMovement.created_by,
        badMovement.business_date,
        badMovement.shift_id,
        badMovement.created_at,
      );
    }
  });

  tx();
}

export function getDb(): Database.Database {
  if (!db) {
    const dbPath = getDbPath();

    db = new Database(dbPath);

    db.function(
      'erp_business_date',
      { deterministic: true },
      (value: unknown) => getStoredTimestampBusinessDate(value),
    );

    db.exec(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT DEFAULT 'cashier',
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS auth_recovery_requests (
        request_id TEXT PRIMARY KEY,

        device_code TEXT NOT NULL,

        created_at_ms INTEGER NOT NULL,

        expires_at_ms INTEGER NOT NULL,

        used_at_ms INTEGER
      );

      CREATE INDEX IF NOT EXISTS
        idx_auth_recovery_requests_expiry
      ON auth_recovery_requests(
        expires_at_ms
      );

      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        category_id INTEGER REFERENCES categories(id),
        image_path TEXT,
        description TEXT,
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS product_variants (
        id INTEGER PRIMARY KEY,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        barcode TEXT UNIQUE,
        size TEXT,
        color TEXT,
        buy_price REAL NOT NULL DEFAULT 0,
        sell_price REAL NOT NULL DEFAULT 0,
        min_stock INTEGER DEFAULT 5,
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS promotions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        name TEXT NOT NULL,

        type TEXT NOT NULL,

        value REAL NOT NULL DEFAULT 0,

        buy_qty INTEGER,
        free_qty INTEGER,

        scope_type TEXT NOT NULL DEFAULT 'all',
        category_id INTEGER,

        is_active INTEGER NOT NULL DEFAULT 0,

        created_by INTEGER,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (category_id)
          REFERENCES categories(id),

        FOREIGN KEY (created_by)
          REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS promotion_products (
        promotion_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,

        PRIMARY KEY (
          promotion_id,
          product_id
        ),

        FOREIGN KEY (promotion_id)
          REFERENCES promotions(id)
          ON DELETE CASCADE,

        FOREIGN KEY (product_id)
          REFERENCES products(id)
          ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS stock_movements (
        id INTEGER PRIMARY KEY,
        variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        quantity REAL NOT NULL,
        reference_id INTEGER,
        reference_type TEXT,
        notes TEXT,
        created_by INTEGER REFERENCES users(id),
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS stock_count_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        category_id INTEGER,
        created_by INTEGER,
        approved_by INTEGER,
        canceled_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        approved_at TEXT,
        canceled_at TEXT,
        FOREIGN KEY (category_id) REFERENCES categories(id),
        FOREIGN KEY (created_by) REFERENCES users(id),
        FOREIGN KEY (approved_by) REFERENCES users(id),
        FOREIGN KEY (canceled_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS stock_count_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        variant_id INTEGER NOT NULL,
        system_stock REAL NOT NULL DEFAULT 0,
        actual_stock REAL,
        notes TEXT,
        updated_at TEXT,
        FOREIGN KEY (session_id) REFERENCES stock_count_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (variant_id) REFERENCES product_variants(id),
        UNIQUE(session_id, variant_id)
      );

      CREATE TABLE IF NOT EXISTS salespeople (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        user_id INTEGER
          REFERENCES users(id),

        name TEXT NOT NULL
          COLLATE NOCASE
          UNIQUE,

        is_active INTEGER NOT NULL DEFAULT 1,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS
        idx_salespeople_active_name

      ON salespeople(
        is_active,
        name
      );

      CREATE TABLE IF NOT EXISTS salesperson_targets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        salesperson_id INTEGER NOT NULL,

        month TEXT NOT NULL,

        target_amount REAL NOT NULL DEFAULT 0,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (salesperson_id)
          REFERENCES salespeople(id)
          ON DELETE CASCADE,

        UNIQUE (
          salesperson_id,
          month
        )
      );

      CREATE INDEX IF NOT EXISTS
        idx_salesperson_targets_month

      ON salesperson_targets(
        month,
        salesperson_id
      );


      CREATE TABLE IF NOT EXISTS sales (
        id INTEGER PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'sale',
        customer_id INTEGER,
        user_id INTEGER REFERENCES users(id),
        salesperson_id INTEGER
          REFERENCES salespeople(id),
        salesperson_name TEXT,
        business_date TEXT,
        sub_total REAL NOT NULL DEFAULT 0,
        discount_value REAL NOT NULL DEFAULT 0,

        promotion_id INTEGER,
        promotion_name TEXT,
        promotion_discount_value REAL NOT NULL DEFAULT 0,

        grand_total REAL NOT NULL DEFAULT 0,
        paid REAL NOT NULL DEFAULT 0,
        change_amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS sale_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        sale_id INTEGER NOT NULL,

        payment_method TEXT NOT NULL,

        amount REAL NOT NULL DEFAULT 0,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (sale_id)
          REFERENCES sales(id)
          ON DELETE CASCADE,

        UNIQUE (sale_id, payment_method)
      );

      CREATE INDEX IF NOT EXISTS
        idx_sale_payments_sale_id
      ON sale_payments(sale_id);

      CREATE TABLE IF NOT EXISTS sale_items (
        id INTEGER PRIMARY KEY,
        sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        variant_id INTEGER REFERENCES product_variants(id),
        product_name TEXT NOT NULL,
        barcode TEXT,
        size TEXT,
        color TEXT,
        quantity REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        unit_price REAL NOT NULL,
        promotion_discount_value REAL NOT NULL DEFAULT 0,
        line_total REAL NOT NULL,
        is_gift INTEGER NOT NULL DEFAULT 0,
        promotion_group_id TEXT
      );

      CREATE TABLE IF NOT EXISTS sale_promotion_snapshots (
        sale_id INTEGER PRIMARY KEY,
        promotion_id INTEGER NOT NULL,
        promotion_name TEXT NOT NULL,
        promotion_type TEXT NOT NULL,
        promotion_value REAL NOT NULL DEFAULT 0,
        buy_qty INTEGER,
        free_qty INTEGER,
        scope_type TEXT NOT NULL,
        category_id INTEGER,
        product_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (sale_id)
          REFERENCES sales(id)
          ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sale_loyalty_snapshots (
        sale_id INTEGER PRIMARY KEY,

        enabled INTEGER NOT NULL DEFAULT 1,

        earn_amount REAL NOT NULL DEFAULT 100,
        earn_points REAL NOT NULL DEFAULT 1,

        point_value REAL NOT NULL DEFAULT 1,

        min_redeem_points REAL NOT NULL DEFAULT 1,

        source TEXT NOT NULL DEFAULT 'exact',

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (sale_id)
          REFERENCES sales(id)
          ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sale_promotion_units (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        sale_id INTEGER NOT NULL,
        original_sale_item_id INTEGER NOT NULL,
        promotion_group_id TEXT NOT NULL,

        original_variant_id INTEGER NOT NULL,
        current_variant_id INTEGER NOT NULL,

        original_unit_price REAL NOT NULL DEFAULT 0,
        current_unit_price REAL NOT NULL DEFAULT 0,

        original_unit_cost REAL,
        current_unit_cost REAL,

        original_is_gift INTEGER NOT NULL DEFAULT 0,
        current_is_gift INTEGER NOT NULL DEFAULT 0,

        is_returned INTEGER NOT NULL DEFAULT 0,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (sale_id)
          REFERENCES sales(id)
          ON DELETE CASCADE,

        FOREIGN KEY (original_sale_item_id)
          REFERENCES sale_items(id)
          ON DELETE CASCADE,

        FOREIGN KEY (original_variant_id)
          REFERENCES product_variants(id),

        FOREIGN KEY (current_variant_id)
          REFERENCES product_variants(id)
      );

      CREATE INDEX IF NOT EXISTS
        idx_sale_promotion_units_sale_group
      ON sale_promotion_units (
        sale_id,
        promotion_group_id
      );

      CREATE TABLE IF NOT EXISTS sale_exchanges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        original_sale_id INTEGER NOT NULL,
        user_id INTEGER,
        promotion_group_id TEXT NOT NULL,

        old_group_total REAL NOT NULL DEFAULT 0,
        new_group_total REAL NOT NULL DEFAULT 0,
        difference_amount REAL NOT NULL DEFAULT 0,

        old_invoice_sub_total REAL,
        new_invoice_sub_total REAL,

        old_promotion_discount_value REAL,
        new_promotion_discount_value REAL,

        old_normal_discount_value REAL,
        new_normal_discount_value REAL,

        old_loyalty_discount_value REAL,
        new_loyalty_discount_value REAL,

        old_invoice_grand_total REAL,
        new_invoice_grand_total REAL,

        old_net_total REAL,
        new_net_total REAL,
        loyalty_earned_points_adjustment INTEGER NOT NULL DEFAULT 0,

        loyalty_redeemed_points_adjustment INTEGER NOT NULL DEFAULT 0,
        cash_collection_amount REAL NOT NULL DEFAULT 0,
        debt_reduction_amount REAL NOT NULL DEFAULT 0,
        cash_refund_amount REAL NOT NULL DEFAULT 0,

        payment_method TEXT NOT NULL DEFAULT 'store_cash',
        reason TEXT,

        before_state_json TEXT NOT NULL DEFAULT '[]',
        after_state_json TEXT NOT NULL DEFAULT '[]',

        business_date TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        cancelled_at TEXT,
        cancelled_by INTEGER,
        cancel_reason TEXT,

        FOREIGN KEY (original_sale_id)
          REFERENCES sales(id)
          ON DELETE CASCADE,

        FOREIGN KEY (user_id)
          REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS sale_exchange_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        exchange_id INTEGER NOT NULL,
        promotion_unit_id INTEGER NOT NULL,

        old_variant_id INTEGER NOT NULL,
        new_variant_id INTEGER NOT NULL,

        old_unit_price REAL NOT NULL DEFAULT 0,
        new_unit_price REAL NOT NULL DEFAULT 0,
        old_unit_cost REAL,
        new_unit_cost REAL,
        old_is_gift INTEGER NOT NULL DEFAULT 0,
        new_is_gift INTEGER NOT NULL DEFAULT 0,

        quantity REAL NOT NULL DEFAULT 1,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (exchange_id)
          REFERENCES sale_exchanges(id)
          ON DELETE CASCADE,

        FOREIGN KEY (promotion_unit_id)
          REFERENCES sale_promotion_units(id),

        FOREIGN KEY (old_variant_id)
          REFERENCES product_variants(id),

        FOREIGN KEY (new_variant_id)
          REFERENCES product_variants(id)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        phone TEXT UNIQUE,
        email TEXT,
        address TEXT,
        notes TEXT,
        points_balance INTEGER DEFAULT 0,
        total_spent REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS loyalty_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        sale_id INTEGER,
        type TEXT NOT NULL, 
        points INTEGER NOT NULL,
        amount REAL DEFAULT 0,
        notes TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (sale_id) REFERENCES sales(id)
      );

      CREATE TABLE IF NOT EXISTS suppliers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        phone TEXT UNIQUE,
        email TEXT,
        address TEXT,
        notes TEXT,
        total_purchased REAL DEFAULT 0,
        balance REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS purchase_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        supplier_id INTEGER NOT NULL,
        total_amount REAL NOT NULL DEFAULT 0,
        sub_total REAL NOT NULL DEFAULT 0,
        discount_type TEXT DEFAULT 'amount',
        discount_input REAL NOT NULL DEFAULT 0,
        discount_value REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        remaining_amount REAL NOT NULL DEFAULT 0,
        payment_status TEXT NOT NULL DEFAULT 'unpaid',
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
      );

      CREATE TABLE IF NOT EXISTS purchase_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        purchase_id INTEGER NOT NULL,
        variant_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        barcode TEXT,
        size TEXT,
        color TEXT,
        quantity REAL NOT NULL,
        unit_cost REAL NOT NULL,
        previous_buy_price REAL,
        line_total REAL NOT NULL,
        FOREIGN KEY (purchase_id) REFERENCES purchase_invoices(id),
        FOREIGN KEY (variant_id) REFERENCES product_variants(id)
      );

      CREATE TABLE IF NOT EXISTS supplier_payment_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        supplier_id INTEGER NOT NULL,
        purchase_id INTEGER,

        amount REAL NOT NULL DEFAULT 0,

        payment_method TEXT DEFAULT 'cash',
        notes TEXT,

        created_by INTEGER,
        business_date TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        cancelled_at TEXT,
        cancelled_by INTEGER,
        cancel_reason TEXT,

        replacement_batch_id INTEGER,

        FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
        FOREIGN KEY (purchase_id) REFERENCES purchase_invoices(id),
        FOREIGN KEY (created_by) REFERENCES users(id),
        FOREIGN KEY (cancelled_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS supplier_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        supplier_id INTEGER NOT NULL,
        purchase_id INTEGER,
        batch_id INTEGER,

        amount REAL NOT NULL,

        payment_method TEXT DEFAULT 'cash',
        notes TEXT,

        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
        FOREIGN KEY (purchase_id) REFERENCES purchase_invoices(id),
        FOREIGN KEY (batch_id) REFERENCES supplier_payment_batches(id)
      );
          
      CREATE TABLE IF NOT EXISTS store_liabilities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        party_name TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT,
        total_amount REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        remaining_amount REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        due_date TEXT,
        notes TEXT,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS store_liability_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        liability_id INTEGER NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        replacement_payment_id INTEGER,

        FOREIGN KEY (liability_id) REFERENCES store_liabilities(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS customer_payment_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        sale_id INTEGER,
        amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_by INTEGER,
        business_date TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        cancelled_at TEXT,
        cancelled_by INTEGER,
        cancel_reason TEXT,

        replacement_batch_id INTEGER,

        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (sale_id) REFERENCES sales(id),
        FOREIGN KEY (created_by) REFERENCES users(id),
        FOREIGN KEY (cancelled_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS customer_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        sale_id INTEGER,
        batch_id INTEGER,
        amount REAL NOT NULL,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (sale_id) REFERENCES sales(id),
        FOREIGN KEY (batch_id) REFERENCES customer_payment_batches(id)
      );

      CREATE TABLE IF NOT EXISTS cash_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        type TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,

        direction TEXT NOT NULL, 
        payment_method TEXT DEFAULT 'cash',

        reference_id INTEGER,
        reference_type TEXT,

        notes TEXT,

        created_by INTEGER,
        business_date TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS cash_day_closings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        business_date TEXT NOT NULL UNIQUE,

        opening_drawer_balance REAL NOT NULL DEFAULT 0,
        day_cash_in REAL NOT NULL DEFAULT 0,
        day_cash_out REAL NOT NULL DEFAULT 0,

        system_closing_balance REAL NOT NULL DEFAULT 0,
        counted_closing_balance REAL NOT NULL DEFAULT 0,
        difference REAL NOT NULL DEFAULT 0,

        carry_over_amount REAL NOT NULL DEFAULT 0,
        transfer_amount REAL NOT NULL DEFAULT 0,
        target_account TEXT,

        closed_by INTEGER,
        closed_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (closed_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS cash_shifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        status TEXT NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'closed')),

        opened_by INTEGER NOT NULL,
        opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

        previous_shift_id INTEGER,

        expected_opening_amount REAL,
        opening_counted_amount REAL NOT NULL DEFAULT 0,
        opening_difference REAL NOT NULL DEFAULT 0,

        expected_closing_amount REAL,
        closing_counted_amount REAL,
        closing_difference REAL,

        left_for_next_shift REAL,
        safe_transfer_amount REAL,

        closed_by INTEGER,
        closed_at TEXT,
        close_reason TEXT,

        FOREIGN KEY (opened_by)
          REFERENCES users(id),

        FOREIGN KEY (closed_by)
          REFERENCES users(id),

        FOREIGN KEY (previous_shift_id)
          REFERENCES cash_shifts(id)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS
        idx_cash_shifts_single_open
      ON cash_shifts(status)
      WHERE status = 'open';

      CREATE INDEX IF NOT EXISTS
        idx_cash_shifts_opened_at
      ON cash_shifts(opened_at);

      CREATE TABLE IF NOT EXISTS cash_shift_variances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        shift_id INTEGER NOT NULL,

        stage TEXT NOT NULL
          CHECK (stage IN ('opening', 'closing')),

        kind TEXT NOT NULL
          CHECK (kind IN ('shortage', 'surplus')),

        amount REAL NOT NULL DEFAULT 0,

        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'resolved')),

        resolution_type TEXT,
        resolution_notes TEXT,

        resolved_by INTEGER,
        resolved_at TEXT,

        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (shift_id)
          REFERENCES cash_shifts(id)
          ON DELETE CASCADE,

        FOREIGN KEY (resolved_by)
          REFERENCES users(id),

        UNIQUE (shift_id, stage)
      );

      CREATE INDEX IF NOT EXISTS
        idx_cash_shift_variances_status
      ON cash_shift_variances(status);

      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT,
        amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        notes TEXT,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        approved_by INTEGER,
        action TEXT NOT NULL,
        entity TEXT,
        entity_id INTEGER,
        details TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (approved_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS sale_returns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        original_sale_id INTEGER NOT NULL,
        customer_id INTEGER,
        user_id INTEGER REFERENCES users(id),
        sub_total REAL NOT NULL DEFAULT 0,
        promotion_discount_value REAL NOT NULL DEFAULT 0,
        normal_discount_value REAL,
        loyalty_discount_value REAL NOT NULL DEFAULT 0,
        refund_amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        reason TEXT,
        notes TEXT,
        loyalty_points_reversed INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (original_sale_id) REFERENCES sales(id) ON DELETE CASCADE,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );

      CREATE TABLE IF NOT EXISTS sale_return_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        return_id INTEGER NOT NULL,
        original_sale_item_id INTEGER NOT NULL,
        promotion_unit_id INTEGER,
        variant_id INTEGER,
        product_name TEXT NOT NULL,
        barcode TEXT,
        size TEXT,
        color TEXT,
        quantity REAL NOT NULL,
        unit_cost REAL NOT NULL DEFAULT 0,
        unit_price REAL NOT NULL,
        promotion_discount_value REAL NOT NULL DEFAULT 0,
        line_total REAL NOT NULL,
        FOREIGN KEY (return_id) REFERENCES sale_returns(id) ON DELETE CASCADE,
        FOREIGN KEY (original_sale_item_id) REFERENCES sale_items(id),
        FOREIGN KEY (promotion_unit_id) REFERENCES sale_promotion_units(id),
        FOREIGN KEY (variant_id) REFERENCES product_variants(id)
      );

    `);

    runDatabaseMigrations(db, [
      {
        version: 1,
        name: 'legacy-current-schema',
        up: () => {
          safeAddColumn(
            db,
            'users',
            'must_change_password',
            'INTEGER NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'activity_logs', 'approved_by', 'INTEGER');

          safeAddColumn(db, 'product_variants', 'discount_price', 'REAL');
          safeAddColumn(db, 'promotions', 'type', `TEXT DEFAULT 'percent'`);

          safeAddColumn(db, 'promotions', 'value', 'REAL DEFAULT 0');

          safeAddColumn(db, 'promotions', 'scope_type', `TEXT DEFAULT 'all'`);

          safeAddColumn(db, 'promotions', 'category_id', 'INTEGER');

          safeAddColumn(db, 'promotions', 'is_active', 'INTEGER DEFAULT 0');

          safeAddColumn(db, 'promotions', 'created_by', 'INTEGER');

          safeAddColumn(db, 'promotions', 'buy_qty', 'INTEGER');
          safeAddColumn(db, 'promotions', 'free_qty', 'INTEGER');
          safeAddColumn(db, 'promotions', 'duration_hours', 'REAL');
          safeAddColumn(db, 'promotions', 'ends_at', 'INTEGER');
          safeAddColumn(db, 'stock_count_sessions', 'category_id', 'INTEGER');
          safeAddColumn(
            db,
            'sales',
            'loyalty_points_earned',
            'INTEGER DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sales',
            'loyalty_points_redeemed',
            'INTEGER DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sales',
            'loyalty_discount_value',
            'REAL DEFAULT 0',
          );
          safeAddColumn(db, 'sales', 'promotion_id', 'INTEGER');

          safeAddColumn(db, 'sales', 'promotion_name', 'TEXT');

          safeAddColumn(
            db,
            'sales',
            'promotion_discount_value',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_items',
            'promotion_discount_value',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_items',
            'is_gift',
            'INTEGER NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'sale_items', 'promotion_group_id', 'TEXT');

          safeAddColumn(db, 'sale_returns', 'normal_discount_value', 'REAL');

          safeAddColumn(
            db,
            'sale_return_items',
            'promotion_unit_id',
            'INTEGER',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'cash_collection_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'debt_reduction_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'cash_refund_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_promotion_units',
            'original_unit_cost',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_promotion_units',
            'current_unit_cost',
            'REAL',
          );

          safeAddColumn(db, 'sale_exchange_items', 'old_unit_cost', 'REAL');

          safeAddColumn(db, 'sale_exchange_items', 'new_unit_cost', 'REAL');

          safeAddColumn(db, 'sale_exchanges', 'old_invoice_sub_total', 'REAL');

          safeAddColumn(db, 'sale_exchanges', 'new_invoice_sub_total', 'REAL');

          safeAddColumn(
            db,
            'sale_exchanges',
            'old_promotion_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'new_promotion_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'old_normal_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'new_normal_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'old_loyalty_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'new_loyalty_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'old_invoice_grand_total',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'new_invoice_grand_total',
            'REAL',
          );

          safeAddColumn(db, 'sale_exchanges', 'old_net_total', 'REAL');

          safeAddColumn(db, 'sale_exchanges', 'new_net_total', 'REAL');

          db.exec(`
            UPDATE sale_promotion_units
            SET original_unit_cost = (
              SELECT si.unit_cost
              FROM sale_items si
              WHERE
                si.id =
                  sale_promotion_units.original_sale_item_id
              LIMIT 1
            )
            WHERE original_unit_cost IS NULL;

            UPDATE sale_promotion_units
            SET current_unit_cost =
              CASE
                WHEN
                  current_variant_id =
                  original_variant_id
                THEN original_unit_cost

                ELSE (
                  SELECT pv.buy_price
                  FROM product_variants pv
                  WHERE
                    pv.id =
                      sale_promotion_units.current_variant_id
                  LIMIT 1
                )
              END
            WHERE current_unit_cost IS NULL;

            UPDATE sale_exchange_items
            SET old_unit_cost = (
              SELECT pv.buy_price
              FROM product_variants pv
              WHERE
                pv.id =
                  sale_exchange_items.old_variant_id
              LIMIT 1
            )
            WHERE old_unit_cost IS NULL;

            UPDATE sale_exchange_items
            SET new_unit_cost = (
              SELECT pv.buy_price
              FROM product_variants pv
              WHERE
                pv.id =
                  sale_exchange_items.new_variant_id
              LIMIT 1
            )
            WHERE new_unit_cost IS NULL;
          `);

          safeAddColumn(
            db,
            'sale_returns',
            'promotion_discount_value',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_return_items',
            'promotion_discount_value',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'loyalty_earned_points_adjustment',
            'INTEGER NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'loyalty_redeemed_points_adjustment',
            'INTEGER NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'sale_exchanges', 'cancelled_at', 'TEXT');

          safeAddColumn(db, 'sale_exchanges', 'cancelled_by', 'INTEGER');

          safeAddColumn(db, 'sale_exchanges', 'cancel_reason', 'TEXT');
          safeAddColumn(db, 'sale_exchanges', 'shift_id', 'INTEGER');
          safeAddColumn(db, 'sale_exchanges', 'cancelled_shift_id', 'INTEGER');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sale_exchanges_cancelled_shift_id
            ON sale_exchanges(cancelled_shift_id);
          `);

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sale_exchanges_shift_id
            ON sale_exchanges(shift_id);
          `);
          safeAddColumn(
            db,
            'sale_loyalty_snapshots',
            'source',
            `TEXT NOT NULL DEFAULT 'exact'`,
          );
          safeAddColumn(db, 'sales', 'parent_sale_id', 'INTEGER');
          safeAddColumn(db, 'sales', 'return_reason', 'TEXT');
          safeAddColumn(db, 'sales', 'type', `TEXT DEFAULT 'sale'`);
          safeAddColumn(db, 'suppliers', 'email', 'TEXT');
          safeAddColumn(db, 'suppliers', 'address', 'TEXT');
          safeAddColumn(db, 'suppliers', 'notes', 'TEXT');
          safeAddColumn(db, 'suppliers', 'total_purchased', 'REAL DEFAULT 0');
          safeAddColumn(db, 'suppliers', 'balance', 'REAL DEFAULT 0');
          safeAddColumn(db, 'suppliers', 'is_active', 'INTEGER DEFAULT 1');
          safeAddColumn(db, 'suppliers', 'updated_at', 'TEXT');
          safeAddColumn(
            db,
            'purchase_invoices',
            'payment_method',
            `TEXT DEFAULT 'cash'`,
          );
          safeAddColumn(db, 'purchase_invoices', 'notes', 'TEXT');
          safeAddColumn(db, 'purchase_invoices', 'sub_total', 'REAL DEFAULT 0');
          safeAddColumn(
            db,
            'purchase_invoices',
            'discount_type',
            `TEXT DEFAULT 'amount'`,
          );

          safeAddColumn(
            db,
            'purchase_invoices',
            'discount_input',
            'REAL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'purchase_invoices',
            'discount_value',
            'REAL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'purchase_invoices',
            'status',
            `TEXT DEFAULT 'active'`,
          );
          safeAddColumn(db, 'purchase_invoices', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'purchase_invoices', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'purchase_invoices', 'cancel_reason', 'TEXT');
          safeAddColumn(db, 'supplier_payments', 'purchase_id', 'INTEGER');
          safeAddColumn(db, 'supplier_payments', 'batch_id', 'INTEGER');
          safeAddColumn(
            db,
            'supplier_payments',
            'payment_method',
            `TEXT DEFAULT 'cash'`,
          );
          safeAddColumn(db, 'supplier_payments', 'notes', 'TEXT');

          safeAddColumn(db, 'customers', 'balance', 'REAL DEFAULT 0');

          safeAddColumn(db, 'sales', 'remaining_amount', 'REAL DEFAULT 0');
          safeAddColumn(db, 'sales', 'payment_status', `TEXT DEFAULT 'paid'`);

          safeAddColumn(db, 'sales', 'business_date', 'TEXT');
          safeAddColumn(db, 'sales', 'shift_id', 'INTEGER');

          db.prepare(
            `
            INSERT OR IGNORE INTO sale_payments (
              sale_id,
              payment_method,
              amount,
              created_at
            )

            SELECT
              s.id,

              CASE
                WHEN s.payment_method IN ('cash', 'store_cash')
                  THEN 'store_cash'

                WHEN s.payment_method IN ('card', 'fawry_machine')
                  THEN 'fawry_machine'

                WHEN s.payment_method IN ('wallet', 'owner_vodafone')
                  THEN 'owner_vodafone'

                WHEN s.payment_method IN ('bank', 'bank_transfer', 'owner_bank')
                  THEN 'owner_bank'

                WHEN s.payment_method = 'store_safe'
                  THEN 'store_safe'

                ELSE IFNULL(s.payment_method, 'store_cash')
              END,

              MIN(
                MAX(IFNULL(s.paid, 0), 0),
                MAX(IFNULL(s.grand_total, 0), 0)
              ),

              s.created_at

            FROM sales s

            WHERE IFNULL(s.type, 'sale') = 'sale'
              AND IFNULL(s.paid, 0) > 0
              AND IFNULL(s.payment_method, '') <> 'split'
            `,
          ).run();

          db.prepare(
            `
            DELETE FROM sale_payments
            WHERE payment_method = 'split'
            `,
          ).run();

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sales_shift_id
            ON sales(shift_id);
          `);
          safeAddColumn(db, 'sales', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'sales', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'sales', 'cancel_reason', 'TEXT');
          safeAddColumn(db, 'sales', 'cancelled_shift_id', 'INTEGER');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sales_cancelled_shift_id
            ON sales(cancelled_shift_id);
          `);
          safeAddColumn(db, 'sale_returns', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'sale_returns', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'sale_returns', 'cancel_reason', 'TEXT');
          safeAddColumn(db, 'sale_returns', 'shift_id', 'INTEGER');

          safeAddColumn(db, 'sale_returns', 'cancelled_shift_id', 'INTEGER');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sale_returns_cancelled_shift_id
            ON sale_returns(cancelled_shift_id);
          `);

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sale_returns_shift_id
            ON sale_returns(shift_id);
          `);
          safeAddColumn(db, 'sale_returns', 'debt_reduction_amount', 'REAL');

          safeAddColumn(db, 'sale_returns', 'cash_refund_amount', 'REAL');

          db.prepare(
            `
            UPDATE sales
            SET business_date = erp_business_date(created_at)
            WHERE business_date IS NULL
              OR TRIM(business_date) = ''
            `,
          ).run();

          safeAddColumn(db, 'customer_payments', 'sale_id', 'INTEGER');
          safeAddColumn(db, 'customer_payments', 'batch_id', 'INTEGER');
          safeAddColumn(
            db,
            'customer_payments',
            'payment_method',
            `TEXT DEFAULT 'cash'`,
          );
          safeAddColumn(db, 'customer_payments', 'notes', 'TEXT');
          safeAddColumn(db, 'customer_payment_batches', 'shift_id', 'INTEGER');

          safeAddColumn(
            db,
            'customer_payment_batches',
            'cancelled_shift_id',
            'INTEGER',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_customer_payment_batches_shift_id
            ON customer_payment_batches(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_customer_payment_batches_cancelled_shift_id
            ON customer_payment_batches(cancelled_shift_id);
          `);
          safeAddColumn(db, 'store_liabilities', 'category', 'TEXT');
          safeAddColumn(
            db,
            'store_liabilities',
            'paid_amount',
            'REAL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'store_liabilities',
            'remaining_amount',
            'REAL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'store_liabilities',
            'status',
            `TEXT DEFAULT 'open'`,
          );
          safeAddColumn(db, 'store_liabilities', 'due_date', 'TEXT');
          safeAddColumn(db, 'store_liabilities', 'updated_at', 'TEXT');
          safeAddColumn(
            db,
            'store_liability_payments',
            'payment_method',
            `TEXT DEFAULT 'cash'`,
          );
          safeAddColumn(db, 'store_liability_payments', 'notes', 'TEXT');

          safeAddColumn(db, 'cash_movements', 'business_date', 'TEXT');
          safeAddColumn(db, 'cash_movements', 'shift_id', 'INTEGER');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_cash_movements_shift_id
            ON cash_movements(shift_id);
          `);
          safeAddColumn(db, 'cash_movements', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'cash_movements', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'cash_movements', 'cancel_reason', 'TEXT');
          safeAddColumn(
            db,
            'cash_movements',
            'replacement_movement_id',
            'INTEGER',
          );
          repairLegacyFirstShiftOpeningTransfer(db);
          safeAddColumn(db, 'expenses', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'expenses', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'expenses', 'cancel_reason', 'TEXT');

          safeAddColumn(db, 'expenses', 'shift_id', 'INTEGER');

          safeAddColumn(db, 'expenses', 'updated_shift_id', 'INTEGER');

          safeAddColumn(db, 'expenses', 'cancelled_shift_id', 'INTEGER');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_expenses_shift_id
            ON expenses(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_expenses_updated_shift_id
            ON expenses(updated_shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_expenses_cancelled_shift_id
            ON expenses(cancelled_shift_id);
          `);

          safeAddColumn(db, 'store_liability_payments', 'cancelled_at', 'TEXT');
          safeAddColumn(
            db,
            'store_liability_payments',
            'cancelled_by',
            'INTEGER',
          );
          safeAddColumn(
            db,
            'store_liability_payments',
            'cancel_reason',
            'TEXT',
          );

          safeAddColumn(db, 'store_liability_payments', 'shift_id', 'INTEGER');

          safeAddColumn(
            db,
            'store_liability_payments',
            'cancelled_shift_id',
            'INTEGER',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_store_liability_payments_shift_id
            ON store_liability_payments(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_store_liability_payments_cancelled_shift_id
            ON store_liability_payments(cancelled_shift_id);
          `);

          safeAddColumn(db, 'purchase_items', 'previous_buy_price', 'REAL');

          safeAddColumn(db, 'purchase_invoices', 'shift_id', 'INTEGER');

          safeAddColumn(
            db,
            'purchase_invoices',
            'cancelled_shift_id',
            'INTEGER',
          );

          safeAddColumn(db, 'supplier_payment_batches', 'shift_id', 'INTEGER');

          safeAddColumn(
            db,
            'supplier_payment_batches',
            'cancelled_shift_id',
            'INTEGER',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_purchase_invoices_shift_id
            ON purchase_invoices(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_purchase_invoices_cancelled_shift_id
            ON purchase_invoices(cancelled_shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_supplier_payment_batches_shift_id
            ON supplier_payment_batches(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_supplier_payment_batches_cancelled_shift_id
            ON supplier_payment_batches(cancelled_shift_id);
          `);

          safeAddColumn(
            db,
            'store_liability_payments',
            'replacement_payment_id',
            'INTEGER',
          );

          safeAddColumn(db, 'store_liabilities', 'cancelled_at', 'TEXT');
          safeAddColumn(db, 'store_liabilities', 'cancelled_by', 'INTEGER');
          safeAddColumn(db, 'store_liabilities', 'cancel_reason', 'TEXT');

          db.prepare(
            `
            UPDATE cash_movements
            SET business_date = (
              SELECT c.business_date
              FROM cash_day_closings c
              WHERE c.id = cash_movements.reference_id
              LIMIT 1
            )
            WHERE reference_type = 'day_close'
              AND (
                business_date IS NULL
                OR TRIM(business_date) = ''
              )
            `,
          ).run();

          normalizeStockMovementTypes(db);

          db.prepare(
            `
            INSERT OR IGNORE INTO sale_loyalty_snapshots (
              sale_id,
              enabled,
              earn_amount,
              earn_points,
              point_value,
              min_redeem_points,
              source
            )

            SELECT
              s.id,

              CASE
                WHEN LOWER(
                  COALESCE(
                    (
                      SELECT value
                      FROM app_settings
                      WHERE key = 'loyalty_enabled'
                      LIMIT 1
                    ),
                    'true'
                  )
                ) = 'true'
                THEN 1
                ELSE 0
              END,

              COALESCE(
                NULLIF(
                  CAST(
                    (
                      SELECT value
                      FROM app_settings
                      WHERE key = 'loyalty_earn_amount'
                      LIMIT 1
                    ) AS REAL
                  ),
                  0
                ),
                100
              ),

              COALESCE(
                NULLIF(
                  CAST(
                    (
                      SELECT value
                      FROM app_settings
                      WHERE key = 'loyalty_earn_points'
                      LIMIT 1
                    ) AS REAL
                  ),
                  0
                ),
                1
              ),

              COALESCE(
                NULLIF(
                  CAST(
                    (
                      SELECT value
                      FROM app_settings
                      WHERE key = 'loyalty_point_value'
                      LIMIT 1
                    ) AS REAL
                  ),
                  0
                ),
                1
              ),

              COALESCE(
                NULLIF(
                  CAST(
                    (
                      SELECT value
                      FROM app_settings
                      WHERE key = 'loyalty_min_redeem_points'
                      LIMIT 1
                    ) AS REAL
                  ),
                  0
                ),
                1
              ),

              'legacy_estimated'
                AS source

            FROM sales s

            WHERE
              IFNULL(
                s.type,
                'sale'
              ) = 'sale'
            `,
          ).run();

          db.prepare(
            `
            UPDATE sale_loyalty_snapshots
            SET source = 'legacy_estimated'

            WHERE source = 'exact'

              AND EXISTS (
                SELECT 1

                FROM sales s

                WHERE
                  s.id =
                    sale_loyalty_snapshots.sale_id

                  AND ABS(
                    strftime(
                      '%s',
                      sale_loyalty_snapshots.created_at
                    )
                    -
                    strftime(
                      '%s',
                      s.created_at
                    )
                  ) > 2
              )
            `,
          ).run();

          db.prepare(
            `
            UPDATE sales
            SET
              remaining_amount = MAX(
                IFNULL(grand_total, 0)
                - IFNULL(paid, 0)
                - IFNULL(
                    (
                      SELECT SUM(cp.amount)
                      FROM customer_payments cp
                      WHERE cp.sale_id = sales.id
                        AND (
                        cp.notes LIKE 'تسوية مديونية بسبب مرتجع RET-%'
                        OR cp.notes LIKE 'تسوية مديونية بسبب استبدال EXC-%'
                      )
                    ),
                    0
                  ),
                0
              ),

              payment_status = CASE
                WHEN (
                  IFNULL(grand_total, 0)
                  - IFNULL(paid, 0)
                  - IFNULL(
                      (
                        SELECT SUM(cp.amount)
                        FROM customer_payments cp
                        WHERE cp.sale_id = sales.id
                          AND (
                            cp.notes LIKE 'تسوية مديونية بسبب مرتجع RET-%'
                            OR cp.notes LIKE 'تسوية مديونية بسبب استبدال EXC-%'
                          )
                      ),
                      0
                    )
                ) <= 0
                THEN 'paid'

                WHEN IFNULL(paid, 0) > 0
                THEN 'partial'

                ELSE 'unpaid'
              END

            WHERE IFNULL(type, 'sale') = 'sale'
              AND cancelled_at IS NULL
            `,
          ).run();
        },
      },

      {
        version: 2,
        name: 'purchase-return-schema',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS purchase_returns (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              purchase_id INTEGER NOT NULL,
              supplier_id INTEGER NOT NULL,

              total_amount REAL NOT NULL DEFAULT 0,

              debt_reduction_amount REAL DEFAULT 0,
              cash_refund_amount REAL DEFAULT 0,

              refund_payment_method TEXT,
              refund_mode TEXT DEFAULT 'cash',

              notes TEXT,

              created_by INTEGER,
              shift_id INTEGER,

              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS purchase_return_items (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              return_id INTEGER NOT NULL,
              purchase_item_id INTEGER NOT NULL,
              variant_id INTEGER NOT NULL,

              product_name TEXT NOT NULL,
              barcode TEXT,
              size TEXT,
              color TEXT,

              quantity REAL NOT NULL,
              unit_cost REAL NOT NULL,
              line_total REAL NOT NULL
            );
          `);

          /*
           * توافق مع قواعد البيانات التي أنشأت
           * purchase_returns سابقًا من Repository layer.
           */
          safeAddColumn(db, 'purchase_returns', 'shift_id', 'INTEGER');

          safeAddColumn(
            db,
            'purchase_returns',
            'debt_reduction_amount',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'cash_refund_amount',
            'REAL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'refund_payment_method',
            'TEXT',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'refund_mode',
            `TEXT DEFAULT 'cash'`,
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_purchase_returns_shift_id
            ON purchase_returns(shift_id);

            CREATE INDEX IF NOT EXISTS
              idx_purchase_returns_purchase_id
            ON purchase_returns(purchase_id);

            CREATE INDEX IF NOT EXISTS
              idx_purchase_return_items_return_id
            ON purchase_return_items(return_id);

            CREATE INDEX IF NOT EXISTS
              idx_purchase_return_items_purchase_item_id
            ON purchase_return_items(purchase_item_id);
          `);
        },
      },

      {
        version: 3,
        name: 'purchase-corrections',

        up: () => {
          safeAddColumn(db, 'purchase_invoices', 'business_date', 'TEXT');

          db.prepare(
            `
            UPDATE purchase_invoices

            SET business_date =
              erp_business_date(created_at)

            WHERE
              business_date IS NULL
              OR TRIM(business_date) = ''
            `,
          ).run();

          safeAddColumn(db, 'purchase_returns', 'cancelled_at', 'TEXT');

          safeAddColumn(db, 'purchase_returns', 'cancelled_by', 'INTEGER');

          safeAddColumn(db, 'purchase_returns', 'cancel_reason', 'TEXT');

          safeAddColumn(
            db,
            'purchase_returns',
            'cancelled_shift_id',
            'INTEGER',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'replacement_return_id',
            'INTEGER',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_purchase_invoices_business_date
            ON purchase_invoices(business_date);

            CREATE INDEX IF NOT EXISTS
              idx_purchase_returns_purchase_active
            ON purchase_returns(
              purchase_id,
              cancelled_at
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_returns_replacement_return_id
            ON purchase_returns(replacement_return_id);
          `);
        },
      },

      {
        version: 4,
        name: 'moving-weighted-average-cost',

        up: () => {
          safeAddColumn(
            db,
            'product_variants',
            'average_cost',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'product_variants',
            'inventory_value',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'stock_movements', 'unit_cost', 'REAL');

          safeAddColumn(db, 'stock_movements', 'cost_value', 'REAL');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_stock_movements_variant_id
            ON stock_movements(variant_id);
          `);

          /*
           * دي نقطة بداية للنسخ القديمة.
           *
           * مش هنزوّر تكلفة الحركات التاريخية القديمة؛
           * هنعتبر قيمة المخزون الحالية وقت الترقية
           * = الكمية الحالية × آخر سعر شراء محفوظ.
           *
           * من بعد Migration V4 كل حركة جديدة
           * هتتحفظ بتكلفتها الحقيقية.
           */
          db.prepare(
            `
            UPDATE product_variants

            SET
              average_cost =
                CASE
                  WHEN (
                    SELECT IFNULL(
                      SUM(
                        CASE
                          WHEN sm.type = 'in'
                            THEN sm.quantity

                          WHEN sm.type = 'out'
                            THEN -sm.quantity

                          ELSE 0
                        END
                      ),
                      0
                    )

                    FROM stock_movements sm

                    WHERE
                      sm.variant_id =
                        product_variants.id
                  ) > 0

                  THEN ROUND(
                    IFNULL(
                      buy_price,
                      0
                    ),
                    4
                  )

                  ELSE 0
                END,

              inventory_value =
                CASE
                  WHEN (
                    SELECT IFNULL(
                      SUM(
                        CASE
                          WHEN sm.type = 'in'
                            THEN sm.quantity

                          WHEN sm.type = 'out'
                            THEN -sm.quantity

                          ELSE 0
                        END
                      ),
                      0
                    )

                    FROM stock_movements sm

                    WHERE
                      sm.variant_id =
                        product_variants.id
                  ) > 0

                  THEN ROUND(
                    (
                      SELECT IFNULL(
                        SUM(
                          CASE
                            WHEN sm.type = 'in'
                              THEN sm.quantity

                            WHEN sm.type = 'out'
                              THEN -sm.quantity

                            ELSE 0
                          END
                        ),
                        0
                      )

                      FROM stock_movements sm

                      WHERE
                        sm.variant_id =
                          product_variants.id
                    )
                    *
                    IFNULL(
                      buy_price,
                      0
                    ),
                    4
                  )

                  ELSE 0
                END
            `,
          ).run();
        },
      },

      {
        version: 5,
        name: 'user-custom-permissions',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS
              user_permissions (
                user_id INTEGER NOT NULL,

                permission TEXT NOT NULL,

                allowed INTEGER NOT NULL
                  CHECK (
                    allowed IN (0, 1)
                  ),

                updated_at TEXT NOT NULL
                  DEFAULT CURRENT_TIMESTAMP,

                PRIMARY KEY (
                  user_id,
                  permission
                ),

                FOREIGN KEY (user_id)
                  REFERENCES users(id)
                  ON DELETE CASCADE
              );

            CREATE INDEX IF NOT EXISTS
              idx_user_permissions_user_id
            ON user_permissions(user_id);
          `);
        },
      },

      {
        version: 6,
        name: 'multi-promotion-snapshots',

        up: () => {
          db.exec(`
          CREATE TABLE
            sale_promotion_snapshots_v6 (
              sale_id INTEGER NOT NULL,

              promotion_id INTEGER NOT NULL,

              promotion_name TEXT NOT NULL,

              promotion_type TEXT NOT NULL,

              promotion_value REAL NOT NULL
                DEFAULT 0,

              buy_qty INTEGER,
              free_qty INTEGER,

              scope_type TEXT NOT NULL,

              category_id INTEGER,

              product_ids_json TEXT NOT NULL
                DEFAULT '[]',

              created_at TEXT
                DEFAULT CURRENT_TIMESTAMP,

              PRIMARY KEY (
                sale_id,
                promotion_id
              ),

              FOREIGN KEY (sale_id)
                REFERENCES sales(id)
                ON DELETE CASCADE
            );

          INSERT OR IGNORE INTO
            sale_promotion_snapshots_v6 (
              sale_id,
              promotion_id,
              promotion_name,
              promotion_type,
              promotion_value,
              buy_qty,
              free_qty,
              scope_type,
              category_id,
              product_ids_json,
              created_at
            )

          SELECT
            sale_id,
            promotion_id,
            promotion_name,
            promotion_type,
            promotion_value,
            buy_qty,
            free_qty,
            scope_type,
            category_id,
            product_ids_json,
            created_at

          FROM sale_promotion_snapshots;

          DROP TABLE
            sale_promotion_snapshots;

          ALTER TABLE
            sale_promotion_snapshots_v6
          RENAME TO
            sale_promotion_snapshots;

          CREATE INDEX IF NOT EXISTS
            idx_sale_promotion_snapshots_sale_id
          ON sale_promotion_snapshots(
            sale_id
          );
        `);
        },
      },

      {
        version: 7,
        name: 'held-sales',

        up: () => {
          db.exec(`
            CREATE TABLE held_sales (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              user_id INTEGER NOT NULL,

              customer_id INTEGER,

              title TEXT NOT NULL
                DEFAULT 'فاتورة معلقة',

              discount_type TEXT NOT NULL
                DEFAULT 'amount',

              discount_value REAL NOT NULL
                DEFAULT 0,

              notes TEXT,

              created_at TEXT NOT NULL
                DEFAULT CURRENT_TIMESTAMP,

              updated_at TEXT NOT NULL
                DEFAULT CURRENT_TIMESTAMP,

              FOREIGN KEY (user_id)
                REFERENCES users(id),

              FOREIGN KEY (customer_id)
                REFERENCES customers(id)
                ON DELETE SET NULL,

              CHECK (
                discount_type IN (
                  'amount',
                  'percent'
                )
              )
            );

            CREATE TABLE held_sale_items (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              held_sale_id INTEGER NOT NULL,

              variant_id INTEGER NOT NULL,

              quantity REAL NOT NULL,

              position INTEGER NOT NULL
                DEFAULT 0,

              FOREIGN KEY (held_sale_id)
                REFERENCES held_sales(id)
                ON DELETE CASCADE,

              FOREIGN KEY (variant_id)
                REFERENCES product_variants(id),

              UNIQUE (
                held_sale_id,
                variant_id
              ),

              CHECK (quantity > 0)
            );

            CREATE INDEX
              idx_held_sales_user_updated
            ON held_sales (
              user_id,
              updated_at
            );

            CREATE INDEX
              idx_held_sale_items_sale
            ON held_sale_items (
              held_sale_id,
              position
            );
          `);
        },
      },

      {
        version: 8,
        name: 'customer-credit-aging',

        up: () => {
          safeAddColumn(db, 'customers', 'credit_limit', 'REAL');

          /*
           * Snapshot وقت البيع عشان نعرف
           * لاحقًا هل الفاتورة تجاوزت الحد
           * الائتماني وبموافقة مين.
           */
          safeAddColumn(db, 'sales', 'credit_limit_at_sale', 'REAL');

          safeAddColumn(db, 'sales', 'customer_balance_before', 'REAL');

          safeAddColumn(
            db,
            'sales',
            'credit_limit_override_approved_by',
            'INTEGER',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sales_customer_open_debt
            ON sales (
              customer_id,
              remaining_amount,
              cancelled_at
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_invoices_supplier_open_debt
            ON purchase_invoices (
              supplier_id,
              remaining_amount,
              cancelled_at
            );
          `);
        },
      },

      {
        version: 9,
        name: 'credit-terms-due-dates',

        up: () => {
          safeAddColumn(db, 'customers', 'credit_days', 'INTEGER');

          safeAddColumn(db, 'suppliers', 'credit_days', 'INTEGER');

          safeAddColumn(db, 'sales', 'due_date', 'TEXT');

          safeAddColumn(db, 'purchase_invoices', 'due_date', 'TEXT');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sales_customer_due_date
            ON sales (
              customer_id,
              due_date,
              remaining_amount,
              cancelled_at
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_invoices_supplier_due_date
            ON purchase_invoices (
              supplier_id,
              due_date,
              remaining_amount,
              cancelled_at
            );
          `);
        },
      },

      {
        version: 10,
        name: 'stock-movement-actors',

        up: () => {
          safeAddColumn(
            db,
            'stock_movements',
            'created_by',
            'INTEGER REFERENCES users(id)',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_stock_movements_created_by
            ON stock_movements(created_by);
          `);
        },
      },

      {
        version: 11,

        name: 'purchase-orders',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS
              purchase_orders (
                id INTEGER PRIMARY KEY
                  AUTOINCREMENT,

                supplier_id INTEGER NOT NULL,

                status TEXT NOT NULL
                  DEFAULT 'draft',

                notes TEXT,

                created_by INTEGER,

                ordered_by INTEGER,
                received_by INTEGER,
                cancelled_by INTEGER,

                purchase_id INTEGER,

                created_at TEXT NOT NULL
                  DEFAULT CURRENT_TIMESTAMP,

                updated_at TEXT NOT NULL
                  DEFAULT CURRENT_TIMESTAMP,

                ordered_at TEXT,
                received_at TEXT,
                cancelled_at TEXT,

                cancel_reason TEXT,

                FOREIGN KEY (supplier_id)
                  REFERENCES suppliers(id),

                FOREIGN KEY (created_by)
                  REFERENCES users(id),

                FOREIGN KEY (ordered_by)
                  REFERENCES users(id),

                FOREIGN KEY (received_by)
                  REFERENCES users(id),

                FOREIGN KEY (cancelled_by)
                  REFERENCES users(id),

                FOREIGN KEY (purchase_id)
                  REFERENCES purchase_invoices(id),

                CHECK (
                  status IN (
                    'draft',
                    'ordered',
                    'received',
                    'cancelled'
                  )
                )
              );

            CREATE TABLE IF NOT EXISTS
              purchase_order_items (
                id INTEGER PRIMARY KEY
                  AUTOINCREMENT,

                purchase_order_id INTEGER NOT NULL,

                variant_id INTEGER NOT NULL,

                product_name TEXT NOT NULL,

                barcode TEXT,
                size TEXT,
                color TEXT,

                quantity REAL NOT NULL,

                unit_cost REAL NOT NULL
                  DEFAULT 0,

                line_total REAL NOT NULL
                  DEFAULT 0,

                FOREIGN KEY (
                  purchase_order_id
                )
                  REFERENCES purchase_orders(id)
                  ON DELETE CASCADE,

                FOREIGN KEY (variant_id)
                  REFERENCES product_variants(id),

                UNIQUE (
                  purchase_order_id,
                  variant_id
                ),

                CHECK (quantity > 0),

                CHECK (unit_cost >= 0)
              );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_orders_supplier
            ON purchase_orders(
              supplier_id,
              status
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_orders_status
            ON purchase_orders(
              status,
              created_at
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_order_items_order
            ON purchase_order_items(
              purchase_order_id
            );

            CREATE INDEX IF NOT EXISTS
              idx_purchase_order_items_variant
            ON purchase_order_items(
              variant_id
            );
          `);
        },
      },

      {
        version: 12,

        name: 'sale-product-price-discount-snapshot',

        up: () => {
          /*
           * Snapshot تاريخي لسعر الكتالوج
           * وخصم "السعر بعد الخصم".
           *
           * الفواتير القديمة لا يمكن معرفة
           * سعر الكتالوج الأصلي لها بأمان،
           * لذلك نعتبر سعرها المحفوظ هو
           * سعر الكتالوج ولا نخترع خصمًا قديمًا.
           */
          safeAddColumn(db, 'sales', 'list_sub_total', 'REAL');

          safeAddColumn(
            db,
            'sales',
            'product_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'sale_items', 'list_unit_price', 'REAL');

          db.prepare(
            `
            UPDATE sales
            SET list_sub_total = sub_total
            WHERE list_sub_total IS NULL
            `,
          ).run();

          db.prepare(
            `
            UPDATE sale_items
            SET list_unit_price = unit_price
            WHERE list_unit_price IS NULL
            `,
          ).run();
        },
      },

      {
        version: 13,

        name: 'sale-product-discount-return-exchange-snapshots',

        up: () => {
          safeAddColumn(db, 'sale_returns', 'list_sub_total', 'REAL');

          safeAddColumn(
            db,
            'sale_returns',
            'product_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(db, 'sale_return_items', 'list_unit_price', 'REAL');

          safeAddColumn(
            db,
            'sale_return_items',
            'product_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'sale_promotion_units',
            'original_list_unit_price',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_promotion_units',
            'current_list_unit_price',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'old_product_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchanges',
            'new_product_discount_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchange_items',
            'old_list_unit_price',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_exchange_items',
            'new_list_unit_price',
            'REAL',
          );

          /*
           * Legacy fallback:
           * لا نخترع خصم منتج تاريخي غير محفوظ.
           */
          db.exec(`
            UPDATE sale_returns
            SET list_sub_total = sub_total
            WHERE list_sub_total IS NULL;

            UPDATE sale_return_items
            SET list_unit_price = unit_price
            WHERE list_unit_price IS NULL;

            UPDATE sale_promotion_units
            SET original_list_unit_price =
              COALESCE(
                (
                  SELECT
                    COALESCE(
                      si.list_unit_price,
                      si.unit_price
                    )

                  FROM sale_items si

                  WHERE
                    si.id =
                      sale_promotion_units.original_sale_item_id

                  LIMIT 1
                ),

                original_unit_price
              )
            WHERE original_list_unit_price IS NULL;

            UPDATE sale_promotion_units
            SET current_list_unit_price =
              CASE
                WHEN
                  current_variant_id =
                  original_variant_id

                THEN
                  COALESCE(
                    original_list_unit_price,
                    current_unit_price
                  )

                ELSE
                  current_unit_price
              END
            WHERE current_list_unit_price IS NULL;

            UPDATE sale_exchange_items
            SET old_list_unit_price = old_unit_price
            WHERE old_list_unit_price IS NULL;

            UPDATE sale_exchange_items
            SET new_list_unit_price = new_unit_price
            WHERE new_list_unit_price IS NULL;
          `);
        },
      },

      {
        version: 14,

        name: 'held-sale-price-snapshots',

        up: () => {
          /*
           * الأعمدة دي اتضافت في Migration 14
           * أثناء تطوير دعم Held Sale.
           *
           * نحتفظ بها للتوافق مع قواعد البيانات
           * التي طُبقت عليها الـMigration بالفعل.
           *
           * قاعدة العمل الحالية:
           * الفاتورة المعلقة لا تحجز السعر.
           * عند الاستكمال يتم استخدام السعر
           * وخصم المنتج الحاليين.
           */
          safeAddColumn(db, 'held_sale_items', 'unit_price', 'REAL');

          safeAddColumn(db, 'held_sale_items', 'list_unit_price', 'REAL');
        },
      },

      {
        version: 15,

        name: 'cash-shift-business-date-snapshot',

        up: () => {
          safeAddColumn(db, 'cash_shifts', 'business_date', 'TEXT');

          /*
           * الشفتات التاريخية تأخذ يوم
           * فتحها القديم مرة واحدة.
           */
          db.prepare(
            `
            UPDATE cash_shifts

            SET business_date =
              erp_business_date(opened_at)

            WHERE
              business_date IS NULL

              OR TRIM(
                business_date
              ) = ''
            `,
          ).run();

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_cash_shifts_business_date

            ON cash_shifts(
              business_date
            );
          `);
        },
      },

      {
        version: 16,

        name: 'expense-business-date-snapshot',

        up: () => {
          safeAddColumn(db, 'expenses', 'business_date', 'TEXT');

          /*
           * المصروفات القديمة:
           *
           * لو مرتبطة بشفت نأخذ Snapshot
           * تاريخ الشفت.
           *
           * لو بدون شفت نحتفظ بتاريخها
           * التاريخي القديم من created_at.
           */
          db.prepare(
            `
            UPDATE expenses

            SET business_date =
              COALESCE(
                (
                  SELECT
                    COALESCE(
                      NULLIF(
                        cs.business_date,
                        ''
                      ),

                      erp_business_date(cs.opened_at)
                    )

                  FROM cash_shifts cs

                  WHERE
                    cs.id =
                      expenses.shift_id

                  LIMIT 1
                ),

                erp_business_date(expenses.created_at)
              )

            WHERE
              business_date IS NULL

              OR TRIM(
                business_date
              ) = ''
            `,
          ).run();

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_expenses_business_date

            ON expenses(
              business_date
            );
          `);
        },
      },

      {
        version: 17,

        name: 'financial-operation-business-date-snapshots',

        up: () => {
          safeAddColumn(db, 'purchase_returns', 'business_date', 'TEXT');

          safeAddColumn(db, 'store_liabilities', 'business_date', 'TEXT');

          safeAddColumn(
            db,
            'store_liability_payments',
            'business_date',
            'TEXT',
          );

          db.prepare(
            `
            UPDATE purchase_returns

            SET business_date =
              COALESCE(
                (
                  SELECT
                    COALESCE(
                      NULLIF(
                        cs.business_date,
                        ''
                      ),

                      erp_business_date(cs.opened_at)
                    )

                  FROM cash_shifts cs

                  WHERE
                    cs.id =
                      purchase_returns.shift_id

                  LIMIT 1
                ),

                erp_business_date(purchase_returns.created_at)
              )

            WHERE
              business_date IS NULL

              OR TRIM(
                business_date
              ) = ''
            `,
          ).run();

          db.prepare(
            `
            UPDATE store_liabilities

            SET business_date =
              erp_business_date(created_at)

            WHERE
              business_date IS NULL

              OR TRIM(
                business_date
              ) = ''
            `,
          ).run();

          db.prepare(
            `
            UPDATE store_liability_payments

            SET business_date =
              COALESCE(
                (
                  SELECT
                    COALESCE(
                      NULLIF(
                        cs.business_date,
                        ''
                      ),

                      erp_business_date(cs.opened_at)
                    )

                  FROM cash_shifts cs

                  WHERE
                    cs.id =
                      store_liability_payments.shift_id

                  LIMIT 1
                ),

                erp_business_date(store_liability_payments.created_at)
              )

            WHERE
              business_date IS NULL

              OR TRIM(
                business_date
              ) = ''
            `,
          ).run();

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_purchase_returns_business_date

            ON purchase_returns(
              business_date
            );

            CREATE INDEX IF NOT EXISTS
              idx_store_liabilities_business_date

            ON store_liabilities(
              business_date
            );

            CREATE INDEX IF NOT EXISTS
              idx_store_liability_payments_business_date

            ON store_liability_payments(
              business_date
            );
          `);
        },
      },

      {
        version: 18,

        name: 'salespeople-and-sale-snapshots',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS salespeople (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              name TEXT NOT NULL
                COLLATE NOCASE
                UNIQUE,

              is_active INTEGER NOT NULL DEFAULT 1,

              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS
              idx_salespeople_active_name

            ON salespeople(
              is_active,
              name
            );
          `);

          safeAddColumn(
            db,
            'sales',
            'salesperson_id',
            'INTEGER REFERENCES salespeople(id)',
          );

          safeAddColumn(db, 'sales', 'salesperson_name', 'TEXT');

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_sales_salesperson_id

            ON sales(
              salesperson_id
            );
          `);
        },
      },

      {
        version: 19,

        name: 'salesperson-monthly-targets',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS salesperson_targets (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              salesperson_id INTEGER NOT NULL,

              month TEXT NOT NULL,

              target_amount REAL NOT NULL DEFAULT 0,

              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,

              FOREIGN KEY (salesperson_id)
                REFERENCES salespeople(id)
                ON DELETE CASCADE,

              UNIQUE (
                salesperson_id,
                month
              )
            );

            CREATE INDEX IF NOT EXISTS
              idx_salesperson_targets_month

            ON salesperson_targets(
              month,
              salesperson_id
            );
          `);
        },
      },

      {
        version: 20,

        name: 'held-sale-salesperson',

        up: () => {
          safeAddColumn(
            db,
            'held_sales',
            'salesperson_id',
            'INTEGER REFERENCES salespeople(id)',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_held_sales_salesperson_id

            ON held_sales(
              salesperson_id
            );
          `);
        },
      },

      {
        version: 21,

        name: 'link-salespeople-to-users',

        up: () => {
          safeAddColumn(
            db,
            'salespeople',
            'user_id',
            'INTEGER REFERENCES users(id)',
          );

          db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS
              idx_salespeople_user_id

            ON salespeople(
              user_id
            )

            WHERE user_id IS NOT NULL;
          `);

          /*
           * Backfill لأي فاتورة اتعملت
           * بالكاشير كبائع قبل Migration 21.
           */
          const cashierSales = db
            .prepare(
              `
        SELECT DISTINCT
          u.id AS user_id,
          u.name AS user_name

        FROM sales s

        JOIN users u
          ON u.id = s.user_id

        WHERE
          s.salesperson_id IS NULL

          AND NULLIF(
            TRIM(
              s.salesperson_name
            ),
            ''
          ) IS NOT NULL
        `,
            )
            .all() as Array<{
            user_id: number;
            user_name: string;
          }>;

          for (const cashier of cashierSales) {
            let linked = db
              .prepare(
                `
          SELECT id

          FROM salespeople

          WHERE user_id = ?

          LIMIT 1
          `,
              )
              .get(cashier.user_id) as
              | {
                  id: number;
                }
              | undefined;

            if (!linked) {
              const sameName = db
                .prepare(
                  `
            SELECT
              id,
              user_id

            FROM salespeople

            WHERE name = ?
              COLLATE NOCASE

            LIMIT 1
            `,
                )
                .get(cashier.user_name) as
                | {
                    id: number;
                    user_id: number | null;
                  }
                | undefined;

              if (
                sameName &&
                (sameName.user_id === null ||
                  Number(sameName.user_id) === Number(cashier.user_id))
              ) {
                db.prepare(
                  `
            UPDATE salespeople

            SET
              user_id = ?,
              updated_at =
                CURRENT_TIMESTAMP

            WHERE id = ?
            `,
                ).run(cashier.user_id, sameName.id);

                linked = {
                  id: sameName.id,
                };
              } else if (!sameName) {
                const result = db
                  .prepare(
                    `
              INSERT INTO salespeople (
                user_id,
                name,
                is_active
              )

              VALUES (?, ?, 1)
              `,
                  )
                  .run(cashier.user_id, cashier.user_name);

                linked = {
                  id: Number(result.lastInsertRowid),
                };
              }
            }

            if (linked) {
              db.prepare(
                `
          UPDATE sales

          SET salesperson_id = ?

          WHERE
            salesperson_id
              IS NULL

            AND user_id = ?

            AND NULLIF(
              TRIM(
                salesperson_name
              ),
              ''
            ) IS NOT NULL
          `,
              ).run(linked.id, cashier.user_id);
            }
          }
        },
      },

      {
        version: 22,

        name: 'performance-query-indexes',

        up: () => {
          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_product_variants_product_active

            ON product_variants(
              product_id,
              is_active
            );


            CREATE INDEX IF NOT EXISTS
              idx_sale_items_sale_id

            ON sale_items(
              sale_id
            );

            CREATE INDEX IF NOT EXISTS
              idx_sales_customer_active_created

            ON sales(
              customer_id,
              cancelled_at,
              created_at DESC
            );


            CREATE INDEX IF NOT EXISTS
              idx_sale_returns_original_active

            ON sale_returns(
              original_sale_id,
              cancelled_at
            );


            CREATE INDEX IF NOT EXISTS
              idx_sale_return_items_return_id

            ON sale_return_items(
              return_id
            );


            CREATE INDEX IF NOT EXISTS
              idx_sale_exchanges_original_active

            ON sale_exchanges(
              original_sale_id,
              cancelled_at
            );


            CREATE INDEX IF NOT EXISTS
              idx_customer_payments_sale_id

            ON customer_payments(
              sale_id
            );


            CREATE INDEX IF NOT EXISTS
              idx_customer_payment_batches_sale_id

            ON customer_payment_batches(
              sale_id
            );


            CREATE INDEX IF NOT EXISTS
              idx_purchase_items_purchase_id

            ON purchase_items(
              purchase_id
            );


            CREATE INDEX IF NOT EXISTS
              idx_purchase_items_variant_id

            ON purchase_items(
              variant_id
            );


            CREATE INDEX IF NOT EXISTS
              idx_activity_logs_action_id

            ON activity_logs(
              action,
              id
            );


            CREATE INDEX IF NOT EXISTS
              idx_activity_logs_entity_id

            ON activity_logs(
              entity,
              id
            );


            CREATE INDEX IF NOT EXISTS
              idx_activity_logs_user_id

            ON activity_logs(
              user_id,
              id
            );
          `);
        },
      },

      {
        version: 23,

        name: 'purchase-invoice-rounding-adjustments',

        up: () => {
          safeAddColumn(
            db,
            'purchase_invoices',
            'exact_total_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'purchase_invoices',
            'rounding_adjustment',
            'REAL NOT NULL DEFAULT 0',
          );

          /*
           * الفواتير التاريخية:
           * لا نخترع لها فرق تقريب قديم.
           *
           * نعتبر الرقم المحفوظ هو
           * الإجمالي الفعلي والتسوية معًا.
           */
          db.exec(`
            UPDATE purchase_invoices

            SET
              exact_total_amount =
                IFNULL(
                  total_amount,
                  0
                ),

              rounding_adjustment = 0;
          `);
        },
      },

      {
        version: 24,

        name: 'purchase-return-rounding-adjustments',

        up: () => {
          safeAddColumn(
            db,
            'purchase_returns',
            'exact_total_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'rounding_adjustment',
            'REAL NOT NULL DEFAULT 0',
          );

          /*
           * المرتجعات القديمة:
           * نعتبر القيمة المحفوظة
           * هي القيمة الدقيقة والتسوية
           * لأننا لا نملك تاريخ الكسور القديم.
           */
          db.exec(`
            UPDATE purchase_returns

            SET
              exact_total_amount =
                IFNULL(
                  total_amount,
                  0
                ),

              rounding_adjustment = 0;
          `);
        },
      },

      {
        version: 25,

        name: 'purchase-item-group-pricing',

        /*
         * تم إلغاء التجربة قبل إصدارها للمستخدمين.
         *
         * نحتفظ برقم واسم الـMigration فقط
         * حتى تظل قواعد بيانات التطوير التي
         * نفذتها سابقًا قابلة للفتح.
         *
         * أي قاعدة بيانات جديدة أو ترقية
         * من الإصدار المنشور 3.3.0 لن تضيف
         * أي أعمدة خاصة بتسعير المجموعة.
         */
        up: () => {},
      },

      {
        version: 26,
        name: 'sales-cost-value-snapshots',
        up: () => {
          safeAddColumn(db, 'sale_items', 'cost_value', 'REAL');

          safeAddColumn(db, 'sale_return_items', 'cost_value', 'REAL');

          safeAddColumn(
            db,
            'sale_promotion_units',
            'original_cost_value',
            'REAL',
          );

          safeAddColumn(
            db,
            'sale_promotion_units',
            'current_cost_value',
            'REAL',
          );

          safeAddColumn(db, 'sale_exchange_items', 'old_cost_value', 'REAL');

          safeAddColumn(db, 'sale_exchange_items', 'new_cost_value', 'REAL');

          db.exec(`
            UPDATE sale_items
            SET cost_value =
              ROUND(
                IFNULL(unit_cost, 0) *
                IFNULL(quantity, 0),
                2
              )
            WHERE cost_value IS NULL;

            UPDATE sale_return_items
            SET cost_value =
              ROUND(
                IFNULL(unit_cost, 0) *
                IFNULL(quantity, 0),
                2
              )
            WHERE cost_value IS NULL;

            UPDATE sale_promotion_units
            SET original_cost_value =
              ROUND(
                IFNULL(original_unit_cost, 0),
                2
              )
            WHERE original_cost_value IS NULL;

            UPDATE sale_promotion_units
            SET current_cost_value =
              ROUND(
                COALESCE(
                  current_unit_cost,
                  original_unit_cost,
                  0
                ),
                2
              )
            WHERE current_cost_value IS NULL;

            UPDATE sale_exchange_items
            SET old_cost_value =
              ROUND(
                IFNULL(old_unit_cost, 0) *
                IFNULL(quantity, 1),
                2
              )
            WHERE old_cost_value IS NULL;

            UPDATE sale_exchange_items
            SET new_cost_value =
              ROUND(
                IFNULL(new_unit_cost, 0) *
                IFNULL(quantity, 1),
                2
              )
            WHERE new_cost_value IS NULL;
          `);
        },
      },

      {
        version: 27,

        name: 'supplier-payment-settlement-details',

        up: () => {
          safeAddColumn(
            db,
            'supplier_payment_batches',
            'cash_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'supplier_payment_batches',
            'rounding_adjustment',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'supplier_payment_batches',
            'settle_full_balance',
            'INTEGER NOT NULL DEFAULT 0',
          );

          /*
           * الدفعات القديمة:
           * ما عندناش تاريخ يثبت وجود
           * فرق تسوية، فنعتبر الكاش
           * مساويًا للمبلغ المحاسبي.
           */
          db.exec(`
            UPDATE supplier_payment_batches

            SET
              cash_amount =
                IFNULL(amount, 0),

              rounding_adjustment = 0,

              settle_full_balance = 0;
          `);
        },
      },

      {
        version: 28,

        name: 'purchase-return-settlement-details',

        up: () => {
          safeAddColumn(
            db,
            'purchase_returns',
            'credit_amount',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'purchase_returns',
            'settle_cash_refund',
            'INTEGER NOT NULL DEFAULT 0',
          );

          /*
           * المرتجعات القديمة التي كانت
           * "رصيد دائن عند المورد":
           * أي جزء لم يخفض مديونية الفاتورة
           * نعتبره رصيدًا دائنًا محفوظًا.
           */
          db.exec(`
            UPDATE purchase_returns

            SET credit_amount =
              CASE
                WHEN refund_mode = 'credit'
                THEN MAX(
                  0,

                  COALESCE(
                    NULLIF(
                      exact_total_amount,
                      0
                    ),

                    total_amount,

                    0
                  )
                  -
                  IFNULL(
                    debt_reduction_amount,
                    0
                  )
                )

                ELSE 0
              END,

              settle_cash_refund = 0;
          `);
        },
      },

      {
        version: 29,

        name: 'purchase-invoice-settlement-intent',

        up: () => {
          safeAddColumn(
            db,
            'purchase_invoices',
            'settle_full_balance',
            'INTEGER NOT NULL DEFAULT 0',
          );

          /*
           * الفواتير الموجودة بالفعل:
           *
           * الشكل الجديد للتسوية:
           * total_amount = exact_total_amount
           * مع rounding_adjustment غير صفر.
           *
           * الشكل القديم كان يغير total_amount
           * نفسه إلى الرقم المقرب، لذلك لا نخلط
           * بين النظامين.
           *
           * أما التسويات القديمة التي كان فرقها
           * صفر فلا يمكن إثبات نيتها، ولذلك
           * تظل false بدل التخمين.
           */
          db.exec(`
            UPDATE purchase_invoices

            SET settle_full_balance =
              CASE
                WHEN
                  ABS(
                    IFNULL(
                      rounding_adjustment,
                      0
                    )
                  ) > 0.0001

                  AND ABS(
                    IFNULL(
                      total_amount,
                      0
                    )
                    -
                    COALESCE(
                      NULLIF(
                        exact_total_amount,
                        0
                      ),
                      total_amount,
                      0
                    )
                  ) <= 0.0001

                  AND IFNULL(
                    remaining_amount,
                    0
                  ) <= 0.0001

                THEN 1

                ELSE 0
              END;
          `);
        },
      },

      {
        version: 30,

        name: 'purchase-item-entered-unit-cost',

        /*
         * تم إلغاء العمود قبل الإصدار العام.
         *
         * unit_cost أصبح هو Snapshot سعر
         * الشراء الأصلي، لذلك لا نحتاج
         * نسخة مكررة منه.
         *
         * نحتفظ بالـMigration كـslot فارغ
         * لحماية قواعد بيانات التطوير
         * التي نفذته بالفعل.
         */
        up: () => {},
      },

      {
        version: 31,

        name: 'supplier-credit-allocations',

        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS supplier_credit_allocations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              supplier_id INTEGER NOT NULL,

              return_id INTEGER NOT NULL,

              purchase_id INTEGER NOT NULL,

              amount REAL NOT NULL DEFAULT 0,

              created_at TEXT DEFAULT CURRENT_TIMESTAMP,

              FOREIGN KEY (supplier_id)
                REFERENCES suppliers(id),

              FOREIGN KEY (return_id)
                REFERENCES purchase_returns(id),

              FOREIGN KEY (purchase_id)
                REFERENCES purchase_invoices(id)
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_credit_allocations_supplier

            ON supplier_credit_allocations(
              supplier_id
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_credit_allocations_return

            ON supplier_credit_allocations(
              return_id
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_credit_allocations_purchase

            ON supplier_credit_allocations(
              purchase_id
            );
          `);
        },
      },

      {
        version: 32,

        name: 'supplier-credit-allocation-corrections',

        up: () => {
          safeAddColumn(
            db,
            'supplier_credit_allocations',
            'cancelled_at',
            'TEXT',
          );

          safeAddColumn(
            db,
            'supplier_credit_allocations',
            'cancelled_by',
            'INTEGER',
          );

          safeAddColumn(
            db,
            'supplier_credit_allocations',
            'cancel_reason',
            'TEXT',
          );

          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_supplier_credit_allocations_return_active

            ON supplier_credit_allocations(
              return_id,
              cancelled_at
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_credit_allocations_purchase_active

            ON supplier_credit_allocations(
              purchase_id,
              cancelled_at
            );
          `);
        },
      },

      {
        version: 33,

        name: 'repair-legacy-supplier-credit-allocations',

        up: (database) => {
          repairLegacySupplierCreditAllocations(database);
        },
      },

      {
        version: 34,

        name: 'track-return-cancellation-outside-shift',

        up: () => {
          safeAddColumn(
            db,
            'sale_returns',
            'cancelled_outside_shift',
            'INTEGER',
          );
        },
      },

      {
        version: 35,

        name: 'track-exchange-cancellation-outside-shift',

        up: () => {
          safeAddColumn(
            db,
            'sale_exchanges',
            'cancelled_outside_shift',
            'INTEGER',
          );
        },
      },

      {
        version: 36,

        name: 'track-exchange-unit-promotion-discounts',

        up: () => {
          safeAddColumn(
            db,
            'sale_promotion_units',
            'current_promotion_discount_value',
            'REAL',
          );
        },
      },

      {
        version: 37,
        name: 'track-sale-cancellation-outside-shift',

        up: () => {
          safeAddColumn(db, 'sales', 'cancelled_outside_shift', 'INTEGER');
        },
      },

      {
        version: 38,
        name: 'track-purchase-return-cancellation-outside-shift',

        up: () => {
          safeAddColumn(
            db,
            'purchase_returns',
            'cancelled_outside_shift',
            'INTEGER',
          );
        },
      },

      {
        version: 39,
        name: 'track-discretionary-exchange-discounts',
        up: () => {
          safeAddColumn(
            db,
            'sale_exchanges',
            'discount_type',
            "TEXT NOT NULL DEFAULT 'amount'",
          );
          safeAddColumn(
            db,
            'sale_exchanges',
            'discount_input',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_exchanges',
            'exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_exchanges',
            'exchange_discount_delta',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_promotion_units',
            'current_exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_return_items',
            'exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_returns',
            'exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_exchange_items',
            'old_exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
          safeAddColumn(
            db,
            'sale_exchange_items',
            'new_exchange_discount_value',
            'REAL NOT NULL DEFAULT 0',
          );
        },
      },

      {
        version: 40,
        name: 'index-sale-invoice-print-history',
        up: () => {
          db.exec(`
            CREATE INDEX IF NOT EXISTS
              idx_activity_logs_sale_print_lookup
            ON activity_logs (
              entity,
              entity_id,
              action
            );
          `);
        },
      },

      {
        version: 41,
        name: 'supplier-account-credits',
        up: () => {
          db.exec(`
            CREATE TABLE IF NOT EXISTS supplier_account_credits (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              supplier_id INTEGER NOT NULL,

              source_type TEXT NOT NULL CHECK (
                source_type IN (
                  'opening_credit',
                  'advance_payment',
                  'purchase_overpayment',
                  'payment_overpayment'
                )
              ),

              amount REAL NOT NULL CHECK (amount > 0),

              source_id INTEGER,
              payment_method TEXT,
              notes TEXT,

              created_by INTEGER,
              business_date TEXT,
              shift_id INTEGER,

              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

              cancelled_at TEXT,
              cancelled_by INTEGER,
              cancel_reason TEXT,

              FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
              FOREIGN KEY (created_by) REFERENCES users(id),
              FOREIGN KEY (cancelled_by) REFERENCES users(id),
              FOREIGN KEY (shift_id) REFERENCES cash_shifts(id)
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_account_credits_supplier
            ON supplier_account_credits (
              supplier_id,
              cancelled_at,
              created_at
            );

            CREATE UNIQUE INDEX IF NOT EXISTS
              idx_supplier_account_credits_source
            ON supplier_account_credits (
              source_type,
              source_id
            )
            WHERE source_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS supplier_account_credit_allocations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,

              credit_id INTEGER NOT NULL,
              purchase_id INTEGER NOT NULL,

              amount REAL NOT NULL CHECK (amount > 0),

              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

              cancelled_at TEXT,

              FOREIGN KEY (credit_id)
                REFERENCES supplier_account_credits(id),

              FOREIGN KEY (purchase_id)
                REFERENCES purchase_invoices(id)
            );

            CREATE INDEX IF NOT EXISTS
              idx_supplier_account_credit_allocations_credit
            ON supplier_account_credit_allocations (credit_id);

            CREATE INDEX IF NOT EXISTS
              idx_supplier_account_credit_allocations_purchase
            ON supplier_account_credit_allocations (purchase_id);
          `);
        },
      },

      {
        version: 42,
        name: 'reserve-product-variant-barcode-history',
        up: (database) => {
          database.exec(`
            CREATE TABLE IF NOT EXISTS product_variant_barcode_history (
              barcode TEXT NOT NULL PRIMARY KEY,
              variant_id INTEGER NOT NULL
                REFERENCES product_variants(id) ON DELETE CASCADE,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS
              idx_product_variant_barcode_history_variant
            ON product_variant_barcode_history (variant_id);


            INSERT INTO product_variant_barcode_history (
              barcode,
              variant_id
            )
            SELECT
              TRIM(v.barcode),
              v.id
            FROM product_variants v
            WHERE v.barcode IS NOT NULL
              AND TRIM(v.barcode) <> ''
              AND NOT EXISTS (
                SELECT 1
                FROM product_variant_barcode_history h
                WHERE h.barcode = TRIM(v.barcode)
                  AND h.variant_id = v.id
              );

            CREATE TRIGGER IF NOT EXISTS
              trg_variant_barcode_history_insert
            AFTER INSERT ON product_variants
            WHEN NEW.barcode IS NOT NULL
              AND TRIM(NEW.barcode) <> ''
            BEGIN
              SELECT RAISE(
                ABORT,
                'barcode_reserved_by_other_variant'
              )
              WHERE EXISTS (
                SELECT 1
                FROM product_variant_barcode_history
                WHERE barcode = TRIM(NEW.barcode)
                  AND variant_id <> NEW.id
              );

              INSERT OR IGNORE INTO product_variant_barcode_history (
                barcode,
                variant_id
              )
              VALUES (TRIM(NEW.barcode), NEW.id);
            END;

            CREATE TRIGGER IF NOT EXISTS
              trg_variant_barcode_history_update
            AFTER UPDATE OF barcode ON product_variants
            WHEN NEW.barcode IS NOT NULL
              AND TRIM(NEW.barcode) <> ''
            BEGIN
              SELECT RAISE(
                ABORT,
                'barcode_reserved_by_other_variant'
              )
              WHERE EXISTS (
                SELECT 1
                FROM product_variant_barcode_history
                WHERE barcode = TRIM(NEW.barcode)
                  AND variant_id <> NEW.id
              );

              INSERT OR IGNORE INTO product_variant_barcode_history (
                barcode,
                variant_id
              )
              VALUES (TRIM(NEW.barcode), NEW.id);
            END;
          `);
        },
      },
      {
        version: 43,
        name: 'purchase-return-cost-adjustments',
        up: () => {
          safeAddColumn(
            db,
            'purchase_returns',
            'cost_adjustment',
            'REAL NOT NULL DEFAULT 0',
          );
        },
      },
      {
        version: 44,
        name: 'purchase-return-actual-inventory-cost',
        up: () => {
          safeAddColumn(db, 'purchase_return_items', 'inventory_cost', 'REAL');
        },
      },
      {
        version: 45,
        name: 'track-inventory-reversal-cost-adjustments',
        up: () => {
          safeAddColumn(
            db,
            'stock_movements',
            'reversal_cost_adjustment',
            'REAL NOT NULL DEFAULT 0',
          );

          safeAddColumn(
            db,
            'stock_movements',
            'reversal_business_date',
            'TEXT',
          );

          db.exec(
            'CREATE INDEX IF NOT EXISTS idx_stock_reversal_business_date ON stock_movements(reversal_business_date) WHERE reversal_cost_adjustment <> 0',
          );
        },
      },
      {
        version: 46,
        name: 'purchase-item-price-basis',
        up: () => {
          safeAddColumn(db, 'purchase_items', 'supplier_price', 'REAL');
          safeAddColumn(db, 'purchase_items', 'price_units', 'INTEGER');
        },
      },
      {
        version: 47,
        name: 'sale-return-and-exchange-corrections',
        up: () => {
          safeAddColumn(db, 'sale_returns', 'replacement_return_id', 'INTEGER');

          safeAddColumn(
            db,
            'sale_exchanges',
            'replacement_exchange_id',
            'INTEGER',
          );

          db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS
              idx_sale_returns_replacement_return_id
            ON sale_returns(replacement_return_id)
            WHERE replacement_return_id IS NOT NULL;

            CREATE UNIQUE INDEX IF NOT EXISTS
              idx_sale_exchanges_replacement_exchange_id
            ON sale_exchanges(replacement_exchange_id)
            WHERE replacement_exchange_id IS NOT NULL;
          `);
        },
      },
      {
        version: 48,
        name: 'supplier-payment-transfer-fees',
        up: () => {
          safeAddColumn(
            db,
            'supplier_payment_batches',
            'transfer_fee_expense_id',
            'INTEGER',
          );
        },
      },
      {
        version: 49,
        name: 'purchase-and-advance-transfer-fees',
        up: () => {
          safeAddColumn(
            db,
            'purchase_invoices',
            'transfer_fee_expense_id',
            'INTEGER',
          );
          safeAddColumn(
            db,
            'supplier_account_credits',
            'transfer_fee_expense_id',
            'INTEGER',
          );
        },
      },
      {
        version: 50,
        name: 'financial-account-registry',
        up: (database) => initializeFinancialAccountRegistry(database),
      },
      {
        version: 51,
        name: 'financial-account-cash-ledger',
        up: (database) => enableFinancialAccountCashLedger(database),
      },
      {
        version: 52,
        name: 'financial-account-payment-catalog',
        up: (database) => enableFinancialAccountPayments(database),
      },
      {
        version: 53,
        name: 'expense-transfer-fee-links',
        up: (database) => {
          safeAddColumn(
            database,
            'expenses',
            'transfer_fee_expense_id',
            'INTEGER',
          );

          database.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS
              idx_expenses_transfer_fee_expense_id
            ON expenses(transfer_fee_expense_id)
            WHERE transfer_fee_expense_id IS NOT NULL;
          `);
        },
      },
      {
        version: 54,
        name: 'liability-payment-transfer-fee-links',
        up: (database) => {
          safeAddColumn(
            database,
            'store_liability_payments',
            'transfer_fee_expense_id',
            'INTEGER',
          );

          // A corrected payment may keep its original fee, so these are not unique.
          for (const table of [
            'store_liability_payments',
            'supplier_payment_batches',
            'purchase_invoices',
            'supplier_account_credits',
          ]) {
            database.exec(
              `CREATE INDEX IF NOT EXISTS idx_${table}_transfer_fee_expense_id
               ON ${table}(transfer_fee_expense_id)
               WHERE transfer_fee_expense_id IS NOT NULL`,
            );
          }
        },
      },
      {
        version: 55,
        name: 'cash-transfer-fee-links',
        up: (database) => {
          safeAddColumn(
            database,
            'cash_movements',
            'transfer_fee_expense_id',
            'INTEGER',
          );
          database.exec(
            `CREATE INDEX IF NOT EXISTS idx_cash_movements_transfer_fee_expense_id
             ON cash_movements(transfer_fee_expense_id)
             WHERE transfer_fee_expense_id IS NOT NULL`,
          );
          allowTransferFeesOnDisabledAccounts(database);
        },
      },
    ]);

    seedTestAdminUser(db);
    seedDefaultCategories(db);
    seedDefaultAppSettings(db);
  }

  return db;
}

export function resetDatabaseData(): void {
  const database = getDb();

  database.transaction(() => {
    database.exec(`
      

      DELETE FROM activity_logs;
      DELETE FROM auth_recovery_requests;

      DELETE FROM supplier_account_credit_allocations;
      DELETE FROM supplier_account_credits;

      DELETE FROM cash_shift_variances;
      DELETE FROM cash_shifts;

      DELETE FROM expenses;
      DELETE FROM cash_day_closings;
      DELETE FROM cash_movements;
      DELETE FROM financial_accounts WHERE is_system = 0;

      DELETE FROM store_liability_payments;
      DELETE FROM store_liabilities;

      DELETE FROM supplier_credit_allocations;
      DELETE FROM supplier_payments;
      DELETE FROM supplier_payment_batches;

      DELETE FROM purchase_order_items;
      DELETE FROM purchase_orders;

      DELETE FROM purchase_return_items;
      DELETE FROM purchase_returns;

      DELETE FROM purchase_items;
      DELETE FROM purchase_invoices;
      DELETE FROM suppliers;

      DELETE FROM customer_payments;
      DELETE FROM customer_payment_batches;
      DELETE FROM loyalty_transactions;

      DELETE FROM sale_return_items;
      DELETE FROM sale_returns;

      DELETE FROM sale_exchange_items;
      DELETE FROM sale_exchanges;

      DELETE FROM held_sale_items;
      DELETE FROM held_sales;

      DELETE FROM sale_promotion_units;

      DELETE FROM sale_promotion_snapshots;
      DELETE FROM sale_loyalty_snapshots;

      DELETE FROM sale_items;
      DELETE FROM sale_payments;
      DELETE FROM sales;
      DELETE FROM salesperson_targets;
      DELETE FROM salespeople;
      DELETE FROM customers;

      DELETE FROM stock_count_items;
      DELETE FROM stock_count_sessions;

      DELETE FROM stock_movements;
      DELETE FROM promotion_products;
      DELETE FROM promotions;
      DELETE FROM product_variants;
      DELETE FROM products;
      DELETE FROM categories;
      DELETE FROM user_permissions;
      DELETE FROM users;

      DELETE FROM sqlite_sequence;

    `);

    seedTestAdminUser(database);
    seedDefaultCategories(database);
    seedDefaultAppSettings(database);
  })();
}

function safeAddColumn(
  database: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = database
    .prepare(`PRAGMA table_info(${table})`)
    .all() as Array<{
    name: string;
  }>;

  const exists = columns.some((c) => c.name === column);

  if (!exists) {
    database
      .prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      .run();
  }
}

function normalizeStockMovementTypes(database: Database.Database): void {
  // أي رصيد افتتاحي قديم كان متسجل opening هنحوّله لـ in
  // عشان كل حسابات المخزون تبقى موحدة
  database
    .prepare(
      `
      UPDATE stock_movements
      SET type = 'in',
          reference_type = COALESCE(NULLIF(reference_type, ''), 'opening_stock')
      WHERE type IN ('opening', 'product_opening', 'opening_stock')
      `,
    )
    .run();

  // احتياطي لو أي نسخة قديمة كانت مسمية البيع أو المرتجع بأسماء مختلفة
  database
    .prepare(
      `
      UPDATE stock_movements
      SET type = 'out'
      WHERE type IN ('sale_out', 'sales_out')
      `,
    )
    .run();

  database
    .prepare(
      `
      UPDATE stock_movements
      SET type = 'in'
      WHERE type IN ('return_in', 'sale_return', 'return')
      `,
    )
    .run();
}

function seedTestAdminUser(database: Database.Database): void {
  /*
   * هذا المستخدم للاختبارات فقط.
   *
   * Production لا يحتوي
   * على أي Default Admin.
   */

  if (!isTestAdminSeedAllowed(app.isPackaged)) {
    return;
  }

  const testPassword = String(process.env.ERP_TEST_ADMIN_PASSWORD || '');

  if (!testPassword) {
    return;
  }

  const existingAdmin = database
    .prepare(
      `
        SELECT id

        FROM users

        WHERE username = ?

        LIMIT 1
        `,
    )
    .get('admin');

  if (existingAdmin) {
    return;
  }

  database
    .prepare(
      `
      INSERT INTO users (
        name,
        username,
        password,
        role,
        is_active,
        must_change_password
      )

      VALUES (
        ?, ?, ?, ?, 1, 0
      )
      `,
    )
    .run('Test Administrator', 'admin', hashPassword(testPassword), 'admin');
}

function seedDefaultCategories(database: Database.Database): void {
  const countRow = database
    .prepare(`SELECT COUNT(*) as count FROM categories`)
    .get() as { count: number };

  if (countRow.count > 0) {
    return;
  }

  const stmt = database.prepare(`
    INSERT INTO categories (name, description, is_active)
    VALUES (?, ?, 1)
  `);

  const defaults = [
    ['كاجوال', 'ملابس كاجوال'],
    ['رسمي', 'ملابس رسمية'],
    ['رياضي', 'ملابس رياضية'],
    ['أطفال', 'ملابس أطفال'],
  ];

  const insertMany = database.transaction((items: string[][]) => {
    for (const item of items) {
      stmt.run(item[0], item[1]);
    }
  });

  insertMany(defaults);
  console.log('Seeded default categories');
}

export function seedDefaultAppSettings(database: Database.Database): void {
  const defaults: Array<{ key: string; value: string }> = [
    { key: 'app_theme', value: 'dark' },

    { key: 'barcode_label_width_mm', value: '35' },
    { key: 'barcode_label_height_mm', value: '25' },
    { key: 'barcode_copies', value: '1' },
    { key: 'barcode_auto_print_after_save', value: 'false' },

    { key: 'barcode_content_offset_x_mm', value: '0' },
    { key: 'barcode_content_offset_y_mm', value: '0' },
    { key: 'barcode_store_name_font_size', value: '7' },
    { key: 'barcode_store_name_position', value: 'top' },
    { key: 'barcode_store_name_align', value: 'center' },
    { key: 'barcode_name_font_size', value: '8' },
    { key: 'barcode_name_position', value: 'top' },
    { key: 'barcode_name_align', value: 'center' },

    { key: 'barcode_price_font_size', value: '7' },
    { key: 'barcode_price_position', value: 'bottom' },
    { key: 'barcode_price_align', value: 'center' },

    { key: 'barcode_size_font_size', value: '6' },
    { key: 'barcode_size_position', value: 'above_barcode' },
    { key: 'barcode_size_align', value: 'center' },

    { key: 'barcode_color_font_size', value: '6' },
    { key: 'barcode_color_position', value: 'above_barcode' },
    { key: 'barcode_color_align', value: 'center' },

    { key: 'barcode_value_font_size', value: '7' },
    { key: 'barcode_value_position', value: 'below_barcode' },
    { key: 'barcode_value_align', value: 'center' },

    { key: 'barcode_svg_height', value: '22' },

    { key: 'loyalty_enabled', value: 'true' },

    // كل كام جنيه = نقطة
    { key: 'loyalty_earn_amount', value: '100' },

    // عدد النقط المكتسبة لكل مبلغ
    { key: 'loyalty_earn_points', value: '1' },

    // قيمة النقطة عند الخصم بالجنيه
    { key: 'loyalty_point_value', value: '1' },

    // أقل عدد نقاط ينفع يستخدمهم
    { key: 'loyalty_min_redeem_points', value: '1' },
  ];

  const existsStmt = database.prepare(
    `SELECT key FROM app_settings WHERE key = ? LIMIT 1`,
  );

  const insertStmt = database.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)`,
  );

  const tx = database.transaction(() => {
    for (const item of defaults) {
      const exists = existsStmt.get(item.key);

      if (!exists) {
        insertStmt.run(item.key, item.value);
      }
    }
  });

  tx();
}
