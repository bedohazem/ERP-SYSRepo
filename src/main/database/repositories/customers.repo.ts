import { assertPaymentMethodChange } from './payment-method-settings.repo';
import { parseStoredUtcTimestamp } from '../../../shared/business-time';
import { getDb } from '../db';
import { createCashMovement, resolveCashAccount } from './cash.repo';
import {
  recordCustomerRefundFee,
  resolveCustomerRefundFee,
} from './customer-refund-fees.repo';
import {
  getAttributableOpenCashShift,
  getOpenCashShift,
  resolveFinancialOperationShift,
} from './cash-shifts.repo';
import { roundMoney } from '../../../shared/money';
import { resolveFinancialBusinessDate } from '../financial-business-date';

function getCurrentBusinessDate(db: ReturnType<typeof getDb>) {
  const row = db
    .prepare(
      `
      SELECT erp_business_date(CURRENT_TIMESTAMP) AS business_date
      `,
    )
    .get() as {
    business_date: string;
  };

  return String(row?.business_date || '');
}

function isCustomerPaymentAdmin(actorId: number) {
  if (!actorId) {
    return false;
  }

  const actor = getDb()
    .prepare(
      `
      SELECT
        role,
        is_active

      FROM users

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(actorId) as
    | {
        role: string;
        is_active: number;
      }
    | undefined;

  return actor?.role === 'admin' && Number(actor.is_active) === 1;
}

function normalizeCreditLimit(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') {
    return null;
  }

  const amount = Number(value);

  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('الحد الائتماني يجب أن يكون صفر أو رقمًا موجبًا');
  }

  return roundMoney(amount);
}

function normalizeCreditDays(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') {
    return null;
  }

  const days = Number(value);

  if (!Number.isInteger(days) || days < 0) {
    throw new Error('مدة الائتمان يجب أن تكون صفر أو عدد أيام صحيح موجب');
  }

  return days;
}

function getAgingSummaryForCustomer(
  customerId?: number | null,
  search?: string,
) {
  const db = getDb();

  const id = Number(customerId || 0);

  const searchValue = String(search || '').trim();

  const where: string[] = [
    `
    IFNULL(
      s.type,
      'sale'
    ) IN (
      'sale',
      'opening_balance'
    )
    `,

    `
    s.cancelled_at
      IS NULL
    `,

    `
    ROUND(
      IFNULL(
        s.remaining_amount,
        0
      ),
      0
    ) > 0
    `,
  ];

  const params: any[] = [];

  if (id > 0) {
    where.push('s.customer_id = ?');

    params.push(id);
  } else {
    /*
     * نفس Scope الخاص بقائمة العملاء:
     * العملاء النشطون فقط.
     */
    where.push('c.is_active = 1');

    if (searchValue) {
      where.push(`
        (
          c.name LIKE ?

          OR
          IFNULL(
            c.phone,
            ''
          ) LIKE ?

          OR
          IFNULL(
            c.email,
            ''
          ) LIKE ?

          OR
          IFNULL(
            c.address,
            ''
          ) LIKE ?
        )
      `);

      const q = `%${searchValue}%`;

      params.push(q, q, q, q);
    }
  }

  const row = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN age_days <= 30
              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS days_0_30,

        IFNULL(
          SUM(
            CASE
              WHEN age_days
                BETWEEN 31 AND 60
              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS days_31_60,

        IFNULL(
          SUM(
            CASE
              WHEN age_days
                BETWEEN 61 AND 90
              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS days_61_90,

        IFNULL(
          SUM(
            CASE
              WHEN age_days > 90
              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS days_90_plus,

        IFNULL(
          SUM(
            remaining_amount
          ),
          0
        ) AS total

      FROM (
        SELECT
          ROUND(
            IFNULL(
              s.remaining_amount,
              0
            ),
            0
          ) AS remaining_amount,

          MAX(
            0,

            CAST(
              julianday(
                erp_business_date(CURRENT_TIMESTAMP)
              )
              -
              julianday(
                COALESCE(
                  NULLIF(
                    s.business_date,
                    ''
                  ),

                  erp_business_date(s.created_at)
                )
              )

              AS INTEGER
            )
          ) AS age_days

        FROM sales s

        JOIN customers c
          ON c.id =
             s.customer_id

        WHERE
          ${where.join('\nAND ')}
      ) open_sales
      `,
    )
    .get(...params) as any;

  return {
    days_0_30: roundMoney(row?.days_0_30),

    days_31_60: roundMoney(row?.days_31_60),

    days_61_90: roundMoney(row?.days_61_90),

    days_90_plus: roundMoney(row?.days_90_plus),

    total: roundMoney(row?.total),
  };
}

export function getCustomerDueSummary(
  customerId?: number | null,
  search?: string,
) {
  const db = getDb();

  const id = Number(customerId || 0);

  const searchValue = String(search || '').trim();

  const where: string[] = [
    `
    IFNULL(
      s.type,
      'sale'
    ) IN (
      'sale',
      'opening_balance'
    )
    `,

    `
    s.cancelled_at
      IS NULL
    `,

    `
      ROUND(
        IFNULL(
          s.remaining_amount,
          0
        ),
        0
      ) > 0
    `,
  ];

  const params: any[] = [];

  if (id > 0) {
    where.push('s.customer_id = ?');

    params.push(id);
  } else {
    where.push('c.is_active = 1');

    if (searchValue) {
      where.push(`
        (
          c.name LIKE ?

          OR
          IFNULL(
            c.phone,
            ''
          ) LIKE ?

          OR
          IFNULL(
            c.email,
            ''
          ) LIKE ?

          OR
          IFNULL(
            c.address,
            ''
          ) LIKE ?
        )
      `);

      const q = `%${searchValue}%`;

      params.push(q, q, q, q);
    }
  }

  const row = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN
                due_date IS NOT NULL
                AND due_date <
                  today_date

              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS overdue,

        IFNULL(
          SUM(
            CASE
              WHEN
                due_date =
                  today_date

              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS due_today,

        IFNULL(
          SUM(
            CASE
              WHEN
                due_date >
                  today_date

                AND due_date <=
                  date(
                    today_date,
                    '+7 days'
                  )

              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS due_soon,

        IFNULL(
          SUM(
            CASE
              WHEN due_date IS NULL
              THEN remaining_amount
              ELSE 0
            END
          ),
          0
        ) AS without_due_date,

        IFNULL(
          SUM(
            remaining_amount
          ),
          0
        ) AS total_open

      FROM (
        SELECT
          ROUND(
            IFNULL(
              s.remaining_amount,
              0
            ),
            0
          ) AS remaining_amount,

          date(
            NULLIF(
              s.due_date,
              ''
            )
          ) AS due_date,

          erp_business_date(CURRENT_TIMESTAMP) AS today_date

        FROM sales s

        JOIN customers c
          ON c.id =
             s.customer_id

        WHERE
          ${where.join('\nAND ')}
      ) open_sales
      `,
    )
    .get(...params) as any;

  return {
    overdue: roundMoney(row?.overdue),

    due_today: roundMoney(row?.due_today),

    due_soon: roundMoney(row?.due_soon),

    without_due_date: roundMoney(row?.without_due_date),

    total_open: roundMoney(row?.total_open),
  };
}

export type CustomerInput = {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;

  /*
   * null = بدون حد ائتماني.
   * 0 = ممنوع مديونية.
   */
  credit_limit?: number | null;
  /*
   * null = بدون تاريخ استحقاق تلقائي.
   * 0 = نفس يوم الفاتورة.
   */
  credit_days?: number | null;
};

export type CustomerUpdateInput = CustomerInput & {
  id: number;
  is_active?: number;
};

export function getCustomers() {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        c.*,
        COUNT(s.id) AS sales_count,
        MAX(s.created_at) AS last_sale_at
      FROM customers c
      LEFT JOIN sales s
        ON s.customer_id = c.id
        AND IFNULL(
          s.type,
          'sale'
        ) = 'sale'
        AND s.cancelled_at IS NULL
      WHERE c.is_active = 1
      GROUP BY c.id
      ORDER BY c.id DESC
    `,
    )
    .all();
}

export function searchCustomers(query: string) {
  const db = getDb();

  const q = `%${query.trim()}%`;

  return db
    .prepare(
      `
      WITH
      matched_customers AS (
        SELECT
          c.*

        FROM customers c

        WHERE
          c.is_active = 1

          AND (
            c.name LIKE ?
            OR IFNULL(c.phone, '') LIKE ?
            OR IFNULL(c.email, '') LIKE ?
          )

        ORDER BY
          c.id DESC

        LIMIT 30
      ),

      sale_stats AS (
        SELECT
          s.customer_id,

          COUNT(*) AS sales_count,

          MAX(s.created_at)
            AS last_sale_at

        FROM sales s

        JOIN matched_customers mc
          ON mc.id = s.customer_id

        WHERE
          IFNULL(
            s.type,
            'sale'
          ) = 'sale'

          AND s.cancelled_at IS NULL

        GROUP BY
          s.customer_id
      )

      SELECT
        mc.*,

        IFNULL(
          ss.sales_count,
          0
        ) AS sales_count,

        ss.last_sale_at

      FROM matched_customers mc

      LEFT JOIN sale_stats ss
        ON ss.customer_id = mc.id

      ORDER BY
        mc.id DESC
      `,
    )
    .all(q, q, q);
}

export function listCustomers(input?: {
  search?: string;
  debtors_only?: boolean;
  include_summary?: boolean;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const search = input?.search?.trim() || '';

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);

  const offset = Math.max(Number(input?.offset || 0), 0);

  const baseWhere: string[] = [`c.is_active = 1`];

  const baseParams: any[] = [];

  if (search) {
    baseWhere.push(`
      (
        c.name LIKE ?
        OR IFNULL(c.phone, '') LIKE ?
        OR IFNULL(c.email, '') LIKE ?
        OR IFNULL(c.address, '') LIKE ?
      )
    `);

    const q = `%${search}%`;

    baseParams.push(q, q, q, q);
  }

  const rowsWhere = [...baseWhere];

  if (input?.debtors_only) {
    rowsWhere.push(`IFNULL(c.balance, 0) > 0`);
  }

  const rowsWhereSql = `WHERE ${rowsWhere.join(' AND ')}`;

  const rows = db
    .prepare(
      `
    WITH
    paged_customers AS (
      SELECT
        c.*

      FROM customers c

      ${rowsWhereSql}

      ORDER BY
        IFNULL(c.balance, 0) DESC,
        c.id DESC

      LIMIT ?
      OFFSET ?
    ),

    sale_stats AS (
      SELECT
        s.customer_id,

        COUNT(*) AS sales_count,

        MAX(s.created_at)
          AS last_sale_at

      FROM sales s

      JOIN paged_customers pc
        ON pc.id = s.customer_id

      WHERE
        IFNULL(
          s.type,
          'sale'
        ) = 'sale'

        AND s.cancelled_at IS NULL

      GROUP BY
        s.customer_id
    )

    SELECT
      pc.*,

      IFNULL(
        ss.sales_count,
        0
      ) AS sales_count,

      ss.last_sale_at

    FROM paged_customers pc

    LEFT JOIN sale_stats ss
      ON ss.customer_id = pc.id

    ORDER BY
      IFNULL(pc.balance, 0) DESC,
      pc.id DESC
    `,
    )
    .all(...baseParams, limit, offset);

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total

      FROM customers c

      ${rowsWhereSql}
    `,
    )
    .get(...baseParams) as {
    total: number;
  };

  if (input?.include_summary === false) {
    return {
      rows,
      total: Number(totalRow?.total || 0),
      limit,
      offset,
      summary: null,
    };
  }

  const debtWhere = [...baseWhere, `IFNULL(c.balance, 0) > 0`];

  const debtWhereSql = `WHERE ${debtWhere.join(' AND ')}`;

  const debtSummaryRow = db
    .prepare(
      `
      SELECT
        COUNT(*) AS debtors_count,
        IFNULL(
          SUM(IFNULL(c.balance, 0)),
          0
        ) AS total_debt

      FROM customers c

      ${debtWhereSql}
    `,
    )
    .get(...baseParams) as any;

  const topDebtor = db
    .prepare(
      `
      SELECT
        c.id,
        c.name,
        c.balance

      FROM customers c

      ${debtWhereSql}

      ORDER BY
        IFNULL(c.balance, 0) DESC,
        c.id DESC

      LIMIT 1
    `,
    )
    .get(...baseParams) as any;

  const aging = getAgingSummaryForCustomer(null, search);

  const due = getCustomerDueSummary(null, search);

  return {
    rows,
    total: Number(totalRow?.total || 0),
    limit,
    offset,

    summary: {
      total_debt: roundMoney(debtSummaryRow?.total_debt),

      debtors_count: Number(debtSummaryRow?.debtors_count || 0),

      top_debtor: topDebtor
        ? {
            id: Number(topDebtor.id),
            name: String(topDebtor.name || ''),
            balance: roundMoney(topDebtor.balance),
          }
        : null,

      aging,
      due,
    },
  };
}

export function createCustomer(input: CustomerInput) {
  const db = getDb();

  const name = input.name?.trim();
  const phone = input.phone?.trim() || null;
  const email = input.email?.trim() || null;
  const address = input.address?.trim() || null;
  const notes = input.notes?.trim() || null;
  const creditLimit = normalizeCreditLimit(input.credit_limit);
  const creditDays = normalizeCreditDays(input.credit_days);

  if (!name) {
    throw new Error('اسم العميل مطلوب');
  }

  const result = db
    .prepare(
      `
      INSERT INTO customers (
        name,
        phone,
        email,
        address,
        notes,
        credit_limit,
        credit_days
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    )
    .run(name, phone, email, address, notes, creditLimit, creditDays);

  return getCustomerById(Number(result.lastInsertRowid));
}

export function updateCustomer(input: CustomerUpdateInput) {
  const db = getDb();

  const name = input.name?.trim();
  const phone = input.phone?.trim() || null;
  const email = input.email?.trim() || null;
  const address = input.address?.trim() || null;
  const notes = input.notes?.trim() || null;

  if (!input.id) {
    throw new Error('Customer ID is required');
  }

  if (!name) {
    throw new Error('اسم العميل مطلوب');
  }

  const current = db
    .prepare(
      `
      SELECT
        credit_limit,
        credit_days

      FROM customers

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(input.id) as
    | {
        credit_limit: number | null;

        credit_days: number | null;
      }
    | undefined;

  if (!current) {
    throw new Error('العميل غير موجود');
  }

  const creditLimit =
    input.credit_limit === undefined
      ? current.credit_limit
      : normalizeCreditLimit(input.credit_limit);

  const creditDays =
    input.credit_days === undefined
      ? current.credit_days
      : normalizeCreditDays(input.credit_days);

  db.prepare(
    `
    UPDATE customers
    SET
      name = ?,
      phone = ?,
      email = ?,
      address = ?,
      notes = ?,
      credit_limit = ?,
      credit_days = ?,
      updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
  `,
  ).run(name, phone, email, address, notes, creditLimit, creditDays, input.id);

  return getCustomerById(input.id);
}

export function deleteCustomer(id: number) {
  const db = getDb();

  const customerId = Number(id);

  if (!customerId) {
    throw new Error('رقم العميل غير صحيح');
  }

  const customer = db
    .prepare(
      `
      SELECT
        id,
        name,
        IFNULL(balance, 0) AS balance
      FROM customers
      WHERE id = ?
        AND is_active = 1
      LIMIT 1
      `,
    )
    .get(customerId) as
    | {
        id: number;
        name: string;
        balance: number;
      }
    | undefined;

  if (!customer) {
    throw new Error('العميل غير موجود');
  }

  const openDebtRow = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(remaining_amount),
          0
        ) AS open_debt
      FROM sales
      WHERE customer_id = ?
        AND IFNULL(
          type,
          'sale'
        ) IN (
          'sale',
          'opening_balance'
        )
        AND cancelled_at IS NULL
        AND remaining_amount > 0
      `,
    )
    .get(customerId) as
    | {
        open_debt: number;
      }
    | undefined;

  const outstandingAmount = roundMoney(
    Math.max(
      Number(customer.balance || 0),

      Number(openDebtRow?.open_debt || 0),
    ),
  );

  if (outstandingAmount > 0) {
    throw new Error(
      `لا يمكن حذف العميل لأن عليه مديونية بقيمة ${outstandingAmount} ج.م`,
    );
  }

  db.prepare(
    `
    UPDATE customers
    SET
      is_active = 0,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    `,
  ).run(customerId);

  return { ok: true };
}

export function getCustomerById(id: number) {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        c.*,
        COUNT(s.id) AS sales_count,
        MAX(s.created_at) AS last_sale_at
      FROM customers c
      LEFT JOIN sales s
        ON s.customer_id = c.id
        AND IFNULL(
          s.type,
          'sale'
        ) = 'sale'
        AND s.cancelled_at IS NULL
      WHERE c.id = ?
      GROUP BY c.id
      LIMIT 1
    `,
    )
    .get(id);
}

export function getCustomerHistory(customerId: number) {
  const db = getDb();

  const customer = getCustomerById(customerId);

  const sales = db
    .prepare(
      `
      SELECT
        id,
        sub_total,
        discount_value,
        grand_total,
        paid,
        remaining_amount,
        payment_status,
        change_amount,
        payment_method,
        loyalty_points_earned,
        loyalty_points_redeemed,
        loyalty_discount_value,
        cancelled_at,
        cancel_reason,
        created_at

      FROM sales

      WHERE customer_id = ?

        AND IFNULL(
          type,
          'sale'
        ) = 'sale'

      ORDER BY id DESC
    `,
    )
    .all(customerId);

  const loyalty = db
    .prepare(
      `
      SELECT *
      FROM loyalty_transactions
      WHERE customer_id = ?
      ORDER BY id DESC
    `,
    )
    .all(customerId);

  return {
    customer,
    sales,
    loyalty,
  };
}

export function adjustCustomerPoints(input: {
  customer_id: number;
  points: number;
  notes?: string | null;
}) {
  const db = getDb();

  const customerId = Number(input.customer_id);
  const points = Number(input.points || 0);

  if (!customerId) {
    throw new Error('Customer ID is required');
  }

  if (!points) {
    throw new Error('عدد النقاط مطلوب');
  }

  const tx = db.transaction(() => {
    const customer = db
      .prepare(
        `
        SELECT points_balance
        FROM customers
        WHERE id = ?
          AND is_active = 1
        LIMIT 1
        `,
      )
      .get(customerId) as
      | {
          points_balance: number;
        }
      | undefined;

    if (!customer) {
      throw new Error('العميل غير موجود');
    }

    const nextPoints = Number(customer.points_balance || 0) + points;

    if (nextPoints < 0) {
      throw new Error('لا يمكن أن يصبح رصيد نقاط العميل سالبًا');
    }

    db.prepare(
      `
      UPDATE customers
      SET
        points_balance = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
      `,
    ).run(nextPoints, customerId);

    db.prepare(
      `
      INSERT INTO loyalty_transactions (
        customer_id,
        sale_id,
        type,
        points,
        amount,
        notes
      )
      VALUES (?, NULL, 'adjust', ?, 0, ?)
    `,
    ).run(customerId, points, input.notes ?? null);

    return getCustomerById(customerId);
  });

  return tx();
}

export function recordCustomerPayment(input: {
  customer_id: number;
  sale_id?: number | null;
  amount: number;
  payment_method?: string;
  notes?: string | null;
  actor_id?: number | null;
}) {
  const db = getDb();

  const customerId = Number(input.customer_id);
  const saleId = input.sale_id ? Number(input.sale_id) : null;
  const amountInput = roundMoney(input.amount);

  const actorId = Number(input.actor_id || 0);

  const paymentMethod = String(input.payment_method || 'cash').trim() || 'cash';

  const financialShift = resolveFinancialOperationShift(
    actorId,
    [paymentMethod],
    'لا يمكن تسجيل دفعة عميل من درج المحل بدون شفت مفتوح',
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  if (!customerId) {
    throw new Error('Customer ID is required');
  }

  if (!Number.isFinite(amountInput) || amountInput <= 0) {
    throw new Error('مبلغ الدفعة غير صحيح');
  }

  const tx = db.transaction(() => {
    const customer = db
      .prepare(`SELECT * FROM customers WHERE id = ? AND is_active = 1 LIMIT 1`)
      .get(customerId) as any;

    if (!customer) {
      throw new Error('العميل غير موجود');
    }

    const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

    const batchResult = db
      .prepare(
        `
        INSERT INTO customer_payment_batches (
          customer_id,
          sale_id,
          amount,
          payment_method,
          notes,
          created_by,
          business_date,
          shift_id
        )
        VALUES (?, ?, 0, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        customerId,
        saleId,
        paymentMethod,
        input.notes?.trim() || null,
        input.actor_id ?? null,
        businessDate,
        openShift?.id ?? null,
      );

    const paymentBatchId = Number(batchResult.lastInsertRowid);

    const insertPayment = db.prepare(`
      INSERT INTO customer_payments (
        customer_id,
        sale_id,
        batch_id,
        amount,
        payment_method,
        notes
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const updateSale = db.prepare(`
      UPDATE sales
      SET
        paid = ?,
        remaining_amount = ?,
        payment_status = ?
      WHERE id = ?
    `);

    let totalPaid = 0;
    const allocations: Array<{
      sale_id: number | null;
      amount: number;
    }> = [];

    // دفعة على فاتورة معينة
    if (saleId) {
      const sale = db
        .prepare(
          `
          SELECT *
          FROM sales
          WHERE id = ?
            AND customer_id = ?
            AND IFNULL(
              type,
              'sale'
            ) IN (
              'sale',
              'opening_balance'
            )
            AND cancelled_at IS NULL
          LIMIT 1
        `,
        )
        .get(saleId, customerId) as any;

      if (!sale) {
        throw new Error('الفاتورة غير موجودة');
      }

      const remaining = roundMoney(sale.remaining_amount);

      if (remaining <= 0) {
        throw new Error('الفاتورة مدفوعة بالكامل بالفعل');
      }

      if (amountInput > remaining) {
        throw new Error(
          `مبلغ الدفعة أكبر من المتبقي على الفاتورة وهو ${roundMoney(
            remaining,
          )} ج.م`,
        );
      }

      const finalAmount = amountInput;

      const newPaid = roundMoney(
        Math.min(
          roundMoney(sale.grand_total),

          roundMoney(sale.paid) + finalAmount,
        ),
      );

      const newRemaining = roundMoney(Math.max(0, remaining - finalAmount));

      const newStatus =
        newRemaining === 0 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

      updateSale.run(newPaid, newRemaining, newStatus, saleId);

      insertPayment.run(
        customerId,
        saleId,
        paymentBatchId,
        finalAmount,
        paymentMethod,
        input.notes?.trim() || `دفعة على فاتورة بيع رقم ${saleId}`,
      );

      totalPaid = finalAmount;

      allocations.push({
        sale_id: saleId,
        amount: finalAmount,
      });
    } else {
      const customerBalance = roundMoney(customer.balance);

      if (customerBalance <= 0) {
        throw new Error('لا يوجد رصيد مستحق على العميل');
      }

      if (amountInput > customerBalance) {
        throw new Error(
          `مبلغ الدفعة أكبر من إجمالي مديونية العميل وهي ${roundMoney(
            customerBalance,
          )} ج.م`,
        );
      }

      let remainingPayment = amountInput;

      const openSales = db
        .prepare(
          `
          SELECT *
          FROM sales
          WHERE customer_id = ?
            AND IFNULL(
              type,
              'sale'
            ) IN (
              'sale',
              'opening_balance'
            )
            AND cancelled_at IS NULL
            AND remaining_amount > 0
          ORDER BY id ASC
        `,
        )
        .all(customerId) as any[];

      if (openSales.length === 0) {
        throw new Error('لا توجد فواتير مفتوحة لهذا العميل');
      }

      for (const sale of openSales) {
        if (remainingPayment <= 0) break;

        const saleRemaining = roundMoney(sale.remaining_amount);

        const payNow = roundMoney(Math.min(remainingPayment, saleRemaining));

        const newPaid = roundMoney(
          Math.min(
            roundMoney(sale.grand_total),

            roundMoney(sale.paid) + payNow,
          ),
        );

        const newRemaining = roundMoney(Math.max(0, saleRemaining - payNow));

        const newStatus =
          newRemaining === 0 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

        updateSale.run(newPaid, newRemaining, newStatus, sale.id);
        insertPayment.run(
          customerId,
          sale.id,
          paymentBatchId,
          payNow,
          paymentMethod,
          input.notes?.trim() ||
            `دفعة عامة موزعة على فاتورة بيع رقم ${sale.id}`,
        );

        totalPaid = roundMoney(totalPaid + payNow);

        remainingPayment = roundMoney(remainingPayment - payNow);

        allocations.push({
          sale_id: sale.id,
          amount: payNow,
        });
      }
    }

    if (totalPaid <= 0) {
      throw new Error('لم يتم تسجيل أي دفعة');
    }

    db.prepare(
      `
      UPDATE customer_payment_batches
      SET amount = ?
      WHERE id = ?
      `,
    ).run(totalPaid, paymentBatchId);

    db.prepare(
      `
      UPDATE customers
      SET
        balance = MAX(IFNULL(balance, 0) - ?, 0),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    ).run(totalPaid, customerId);

    createCashMovement({
      type: 'customer_payment',
      direction: 'in',
      amount: totalPaid,
      payment_method: paymentMethod,

      reference_id: paymentBatchId,
      reference_type: 'customer_payment',

      notes: input.notes?.trim() || 'دفعة من عميل',

      created_by: input.actor_id ?? null,
      business_date: businessDate,
      shift_id: openShift?.id ?? null,
    });

    return {
      ok: true,

      customer_id: customerId,

      payment_batch_id: paymentBatchId,

      paid_amount: totalPaid,

      allocations,
      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function getCustomerPaymentBatchAccess(
  batchId: number,
  actorId?: number | null,
) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        id,
        created_by,

        CASE
          WHEN created_by = ?
            AND datetime(created_at)
              BETWEEN datetime('now', '-24 hours')
              AND datetime('now')
          THEN 0
          ELSE 1
        END AS requires_admin_password

      FROM customer_payment_batches

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(Number(actorId || 0), Number(batchId)) as
    | {
        id: number;
        created_by: number | null;
        requires_admin_password: number;
      }
    | undefined;

  if (!row) {
    throw new Error('دفعة العميل غير موجودة');
  }

  return {
    batch_id: Number(row.id),

    created_by: row.created_by == null ? null : Number(row.created_by),

    requires_admin_password: Number(row.requires_admin_password || 0) === 1,
  };
}

function assertCustomerPaymentBatchIsLatestMutable(
  db: ReturnType<typeof getDb>,
  batchId: number,
  batch: {
    customer_id: number;
    created_at?: string | null;
  },
) {
  /*
   * لازم تكون آخر Batch فعالة للعميل.
   */
  const latestBatch = db
    .prepare(
      `
      SELECT id

      FROM customer_payment_batches

      WHERE customer_id = ?
        AND cancelled_at IS NULL

      ORDER BY
        datetime(created_at) DESC,
        id DESC

      LIMIT 1
      `,
    )
    .get(Number(batch.customer_id)) as
    | {
        id: number;
      }
    | undefined;

  if (Number(latestBatch?.id || 0) !== batchId) {
    throw new Error('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للعميل');
  }

  const allocations = db
    .prepare(
      `
      SELECT
        id,
        sale_id

      FROM customer_payments

      WHERE batch_id = ?

      ORDER BY id ASC
      `,
    )
    .all(batchId) as Array<{
    id: number;
    sale_id: number;
  }>;

  if (allocations.length === 0) {
    throw new Error('لا توجد توزيعات مرتبطة بدفعة العميل');
  }

  const latestAllocationId = Math.max(
    ...allocations.map((allocation) => Number(allocation.id || 0)),
  );

  /*
   * نحمي أيضًا من دفعات Legacy
   * أو دفعات أحدث لم تمر داخل Batch.
   *
   * تسويات المرتجع/الاستبدال الداخلية
   * لها Guards مستقلة أسفل البلوك.
   */
  const newerPayment = db
    .prepare(
      `
      SELECT cp.id

      FROM customer_payments cp

      LEFT JOIN customer_payment_batches b
        ON b.id = cp.batch_id

      WHERE cp.customer_id = ?

        AND cp.id > ?

        AND (
          cp.batch_id IS NOT NULL

          OR (
            IFNULL(cp.notes, '') NOT LIKE
              'تسوية مديونية بسبب مرتجع%'

            AND IFNULL(cp.notes, '') NOT LIKE
              'تسوية مديونية بسبب استبدال%'
          )
        )

        AND (
          cp.batch_id IS NULL
          OR b.cancelled_at IS NULL
        )

      LIMIT 1
      `,
    )
    .get(Number(batch.customer_id), latestAllocationId);

  if (newerPayment) {
    throw new Error('لا يمكن تعديل أو إلغاء الدفعة لوجود دفعة أحدث للعميل');
  }

  /*
   * لو حصل مرتجع بعد الدفعة،
   * ترتيب المديونية تغير.
   * لازم نحافظ على التاريخ كما هو.
   */
  const laterReturn = db
    .prepare(
      `
      SELECT sr.id

      FROM sale_returns sr

      WHERE sr.original_sale_id IN (
        SELECT sale_id

        FROM customer_payments

        WHERE batch_id = ?
      )

        AND datetime(sr.created_at) >=
            datetime(?)

      LIMIT 1
      `,
    )
    .get(batchId, batch.created_at);

  if (laterReturn) {
    throw new Error(
      'لا يمكن تعديل أو إلغاء الدفعة لوجود مرتجع بيع أحدث مرتبط بها',
    );
  }

  /*
   * ونفس القاعدة مع الاستبدال.
   */
  const laterExchange = db
    .prepare(
      `
      SELECT se.id

      FROM sale_exchanges se

      WHERE se.original_sale_id IN (
        SELECT sale_id

        FROM customer_payments

        WHERE batch_id = ?
      )

        AND datetime(se.created_at) >=
            datetime(?)

      LIMIT 1
      `,
    )
    .get(batchId, batch.created_at);

  if (laterExchange) {
    throw new Error(
      'لا يمكن تعديل أو إلغاء الدفعة لوجود استبدال بيع أحدث مرتبط بها',
    );
  }
}

export function cancelCustomerPaymentBatch(input: {
  batch_id: number;
  reason?: string | null;
  /** true لو الفلوس رجعت للعميل بتحويل عليه رسوم. */
  charge_transfer_fee?: boolean;
  actor_id?: number | null;
}) {
  const db = getDb();

  const batchId = Number(input.batch_id || 0);

  if (!batchId) {
    throw new Error('رقم دفعة العميل غير صحيح');
  }

  const actorId = Number(input.actor_id || 0);
  const isAdmin = isCustomerPaymentAdmin(actorId);
  const reason = String(input.reason || '').trim() || 'إلغاء دفعة عميل';

  const batch = db
    .prepare(
      `
      SELECT
        b.*,

        COALESCE(
          NULLIF(b.business_date, ''),
          erp_business_date(b.created_at)
        ) AS accounting_date

      FROM customer_payment_batches b

      WHERE b.id = ?

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (!batch) {
    throw new Error('دفعة العميل غير موجودة');
  }

  if (batch.cancelled_at) {
    throw new Error('دفعة العميل ملغاة بالفعل');
  }

  /*
   * الكاشير لا يقدر يلغي دفعة
   * إلا داخل نفس الشفت الذي
   * تم تسجيل الدفعة فيه.
   *
   * الأدمن له Override.
   */
  if (!isAdmin) {
    const batchShiftId = Number(batch.shift_id || 0);

    const currentShift = getOpenCashShift();

    if (
      batchShiftId <= 0 ||
      !currentShift ||
      Number(currentShift.id) !== batchShiftId
    ) {
      throw new Error(
        'لا يمكن إلغاء دفعة العميل إلا داخل نفس الشفت الذي تم تسجيلها فيه',
      );
    }
  }

  assertCustomerPaymentBatchIsLatestMutable(db, batchId, batch);

  const allocations = db
    .prepare(
      `
      SELECT
        cp.id,
        cp.sale_id,
        cp.amount,

        s.paid,
        s.remaining_amount,
        s.grand_total,
        s.cancelled_at AS sale_cancelled_at

      FROM customer_payments cp

      JOIN sales s
        ON s.id = cp.sale_id

      WHERE cp.batch_id = ?

      ORDER BY cp.id ASC
      `,
    )
    .all(batchId) as any[];

  if (allocations.length === 0) {
    throw new Error('لا توجد توزيعات مرتبطة بدفعة العميل');
  }

  if (allocations.some((allocation) => allocation.sale_cancelled_at)) {
    throw new Error(
      'لا يمكن إلغاء الدفعة لأن إحدى الفواتير المرتبطة بها ملغاة',
    );
  }

  const allocationTotal = allocations.reduce(
    (sum, allocation) => sum + Number(allocation.amount || 0),
    0,
  );

  if (Math.abs(allocationTotal - Number(batch.amount || 0)) > 0.01) {
    throw new Error('بيانات دفعة العميل غير متطابقة');
  }

  const cashMovement = db
    .prepare(
      `
      SELECT *
      FROM cash_movements

      WHERE type = 'customer_payment'

        AND reference_type = 'customer_payment'

        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (!cashMovement) {
    throw new Error('حركة الخزنة الخاصة بدفعة العميل غير موجودة');
  }

  if (cashMovement.cancelled_at) {
    throw new Error('حركة الخزنة الخاصة بالدفعة ملغاة بالفعل');
  }

  const paymentAccount = resolveCashAccount(
    cashMovement.payment_method || batch.payment_method || 'cash',
  );

  const financialShift = resolveFinancialOperationShift(
    actorId,
    [paymentAccount],
    'لا يمكن إلغاء دفعة عميل تؤثر على درج المحل بدون شفت مفتوح',
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const cancellationBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const cashBalanceRow = db
    .prepare(
      `
    SELECT
      IFNULL(
        SUM(
          CASE
            WHEN direction = 'in'
            THEN amount

            WHEN direction = 'out'
            THEN -amount

            ELSE 0
          END
        ),
        0
      ) AS balance

    FROM cash_movements

    WHERE payment_method = ?
      AND cancelled_at IS NULL
    `,
    )
    .get(paymentAccount) as
    | {
        balance: number;
      }
    | undefined;

  // الافتراضي بدون رسوم لأن الإلغاء غالبًا دفعة اتسجلت بالغلط.
  const transferFee = resolveCustomerRefundFee({
    account: paymentAccount,
    amount: allocationTotal,
    override: input.charge_transfer_fee === true ? undefined : 0,
    isAdmin,
  });

  const currentCashBalance = Number(cashBalanceRow?.balance || 0);

  if (currentCashBalance + 0.0001 < allocationTotal) {
    throw new Error(
      `لا يمكن إلغاء الدفعة لأن رصيد حساب الدفع الحالي لا يكفي لعكس مبلغ ${roundMoney(
        allocationTotal,
      )} ج.م`,
    );
  }

  const tx = db.transaction(() => {
    for (const allocation of allocations) {
      const amount = Number(allocation.amount || 0);

      const nextPaid = Math.max(0, Number(allocation.paid || 0) - amount);

      const nextRemaining = Math.min(
        Number(allocation.grand_total || 0),

        Math.max(0, Number(allocation.remaining_amount || 0) + amount),
      );

      const nextStatus =
        nextRemaining <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'unpaid';

      db.prepare(
        `
        UPDATE sales

        SET
          paid = ?,
          remaining_amount = ?,
          payment_status = ?

        WHERE id = ?
        `,
      ).run(nextPaid, nextRemaining, nextStatus, Number(allocation.sale_id));
    }

    db.prepare(
      `
      UPDATE customers

      SET
        balance =
          IFNULL(balance, 0) + ?,

        updated_at = CURRENT_TIMESTAMP

      WHERE id = ?
      `,
    ).run(allocationTotal, Number(batch.customer_id));

    db.prepare(
      `
      UPDATE customer_payment_batches

      SET
        cancelled_at =
          CURRENT_TIMESTAMP,

        cancelled_by = ?,

        cancelled_shift_id = ?,

        cancel_reason = ?

      WHERE id = ?
      `,
    ).run(actorId, openShift?.id ?? null, reason, batchId);

    const refundMovement = createCashMovement({
      type: 'customer_payment',

      direction: 'out',

      amount: allocationTotal,

      payment_method:
        cashMovement.payment_method || batch.payment_method || 'cash',

      reference_id: batchId,

      reference_type: 'customer_payment_cancel',

      notes: `عكس دفعة عميل ملغاة #${batchId}`,

      created_by: actorId,

      business_date: cancellationBusinessDate,

      shift_id: openShift?.id ?? null,
    });

    recordCustomerRefundFee({
      kind: 'customer_payment_cancel',
      sourceId: batchId,
      movementId: Number(refundMovement.lastInsertRowid),
      amount: allocationTotal,
      fee: transferFee,
      account: paymentAccount,
      actorId,
      businessDate: cancellationBusinessDate,
      shiftId: openShift?.id ?? null,
    });

    return {
      success: true,

      batch_id: batchId,

      customer_id: Number(batch.customer_id),

      cancelled_amount: allocationTotal,

      transfer_fee: transferFee,

      cancelled_shift_id: openShift?.id ?? null,

      allocations: allocations.map((allocation) => ({
        sale_id: Number(allocation.sale_id),

        amount: Number(allocation.amount || 0),
      })),
    };
  });

  return tx();
}

export function updateCustomerPaymentBatch(input: {
  batch_id: number;
  amount: number;
  payment_method?: string;
  notes?: string | null;
  actor_id?: number | null;
}) {
  const db = getDb();

  const batchId = Number(input.batch_id || 0);
  const amountInput = roundMoney(input.amount);

  const actorId = Number(input.actor_id || 0);
  const isAdmin = isCustomerPaymentAdmin(actorId);

  if (!batchId) {
    throw new Error('رقم دفعة العميل غير صحيح');
  }

  if (!Number.isFinite(amountInput) || amountInput <= 0) {
    throw new Error('مبلغ الدفعة المعدل غير صحيح');
  }

  const batch = db
    .prepare(
      `
      SELECT
        b.*,

        COALESCE(
          NULLIF(b.business_date, ''),
          erp_business_date(b.created_at)
        ) AS accounting_date

      FROM customer_payment_batches b

      WHERE b.id = ?

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (!batch) {
    throw new Error('دفعة العميل غير موجودة');
  }

  if (batch.cancelled_at) {
    throw new Error('لا يمكن تعديل دفعة ملغاة');
  }

  /*
   * الكاشير لا يقدر يعدل دفعة
   * إلا داخل نفس الشفت الذي
   * تم تسجيل الدفعة فيه.
   *
   * الأدمن له Override.
   */
  if (!isAdmin) {
    const batchShiftId = Number(batch.shift_id || 0);

    const currentShift = getOpenCashShift();

    if (
      batchShiftId <= 0 ||
      !currentShift ||
      Number(currentShift.id) !== batchShiftId
    ) {
      throw new Error(
        'لا يمكن تعديل دفعة العميل إلا داخل نفس الشفت الذي تم تسجيلها فيه',
      );
    }
  }

  assertCustomerPaymentBatchIsLatestMutable(db, batchId, batch);

  const customer = db
    .prepare(
      `
      SELECT *
      FROM customers
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(Number(batch.customer_id)) as any;

  if (!customer) {
    throw new Error('العميل غير موجود');
  }

  const allocations = db
    .prepare(
      `
      SELECT
        cp.id,
        cp.sale_id,
        cp.amount,

        s.paid,
        s.remaining_amount,
        s.grand_total,
        s.cancelled_at AS sale_cancelled_at

      FROM customer_payments cp

      JOIN sales s
        ON s.id = cp.sale_id

      WHERE cp.batch_id = ?

      ORDER BY cp.id ASC
      `,
    )
    .all(batchId) as any[];

  if (allocations.length === 0) {
    throw new Error('لا توجد توزيعات مرتبطة بدفعة العميل');
  }

  if (allocations.some((allocation) => allocation.sale_cancelled_at)) {
    throw new Error(
      'لا يمكن تعديل الدفعة لأن إحدى الفواتير المرتبطة بها ملغاة',
    );
  }

  const oldTotal = allocations.reduce(
    (sum, allocation) => sum + Number(allocation.amount || 0),
    0,
  );

  if (Math.abs(oldTotal - Number(batch.amount || 0)) > 0.01) {
    throw new Error('بيانات دفعة العميل غير متطابقة');
  }

  const cashMovement = db
    .prepare(
      `
      SELECT *
      FROM cash_movements

      WHERE type = 'customer_payment'
        AND direction = 'in'
        AND reference_type = 'customer_payment'
        AND reference_id = ?

      ORDER BY id DESC

      LIMIT 1
      `,
    )
    .get(batchId) as any;

  if (!cashMovement) {
    throw new Error('حركة الخزنة الخاصة بدفعة العميل غير موجودة');
  }

  if (cashMovement.cancelled_at) {
    throw new Error('حركة الخزنة الخاصة بالدفعة ملغاة بالفعل');
  }

  if (Math.abs(Number(cashMovement.amount || 0) - oldTotal) > 0.01) {
    throw new Error('قيمة حركة الخزنة لا تطابق قيمة الدفعة');
  }

  const specificSaleId = Number(batch.sale_id || 0);

  const customerAvailableAfterReverse = Math.max(
    0,
    Number(customer.balance || 0) + oldTotal,
  );

  let availableForNewPayment = customerAvailableAfterReverse;

  if (specificSaleId) {
    const targetSale = allocations.find(
      (allocation) => Number(allocation.sale_id) === specificSaleId,
    );

    if (!targetSale) {
      throw new Error('الفاتورة المرتبطة بالدفعة غير موجودة');
    }

    const oldAllocationOnSale = allocations.reduce(
      (sum, allocation) =>
        Number(allocation.sale_id) === specificSaleId
          ? sum + Number(allocation.amount || 0)
          : sum,
      0,
    );

    availableForNewPayment = Math.min(
      customerAvailableAfterReverse,

      Math.max(
        0,
        Number(targetSale.remaining_amount || 0) + oldAllocationOnSale,
      ),
    );
  }

  if (amountInput > availableForNewPayment + 0.0001) {
    throw new Error(
      `مبلغ الدفعة المعدل أكبر من المديونية المتاحة وهي ${roundMoney(
        availableForNewPayment,
      )} ج.م`,
    );
  }

  const newPaymentMethod =
    String(input.payment_method || batch.payment_method || 'cash').trim() ||
    'cash';

  const oldAccount = resolveCashAccount(
    cashMovement.payment_method || batch.payment_method || 'cash',
  );

  const newAccount = resolveCashAccount(newPaymentMethod);

  assertPaymentMethodChange(newAccount, [oldAccount]);

  const financialShift = resolveFinancialOperationShift(
    actorId,
    Array.from(new Set([oldAccount, newAccount])),
    'لا يمكن تعديل دفعة عميل تؤثر على درج المحل بدون شفت مفتوح',
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const correctionBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const cashBalanceRow = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN direction = 'in'
              THEN amount

              WHEN direction = 'out'
              THEN -amount

              ELSE 0
            END
          ),
          0
        ) AS balance

      FROM cash_movements

      WHERE payment_method = ?
        AND cancelled_at IS NULL
      `,
    )
    .get(oldAccount) as
    | {
        balance: number;
      }
    | undefined;

  const oldAccountBalance = Number(cashBalanceRow?.balance || 0);

  if (oldAccount === newAccount) {
    if (oldAccountBalance + amountInput + 0.0001 < oldTotal) {
      throw new Error('رصيد حساب الدفع الحالي لا يكفي لتنفيذ تعديل الدفعة');
    }
  } else if (oldAccountBalance + 0.0001 < oldTotal) {
    throw new Error('رصيد حساب الدفع القديم لا يكفي لنقل الدفعة إلى حساب آخر');
  }

  const newNotes =
    input.notes === undefined
      ? (batch.notes ?? null)
      : input.notes?.trim() || null;

  const tx = db.transaction(() => {
    // عكس تأثير الدفعة القديمة على الفواتير
    for (const allocation of allocations) {
      const amount = Number(allocation.amount || 0);

      const nextPaid = Math.max(0, Number(allocation.paid || 0) - amount);

      const nextRemaining = Math.min(
        Number(allocation.grand_total || 0),

        Math.max(0, Number(allocation.remaining_amount || 0) + amount),
      );

      const nextStatus =
        nextRemaining <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'unpaid';

      db.prepare(
        `
        UPDATE sales
        SET
          paid = ?,
          remaining_amount = ?,
          payment_status = ?
        WHERE id = ?
        `,
      ).run(nextPaid, nextRemaining, nextStatus, Number(allocation.sale_id));
    }

    // إعادة المديونية القديمة أولاً
    db.prepare(
      `
      UPDATE customers
      SET
        balance =
          IFNULL(balance, 0) + ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
      `,
    ).run(oldTotal, Number(batch.customer_id));

    // إنشاء Batch بديل مع الاحتفاظ
    // بتاريخ ومالك العملية الأصليين
    const newBatchResult = db
      .prepare(
        `
        INSERT INTO customer_payment_batches (
          customer_id,
          sale_id,
          amount,
          payment_method,
          notes,
          created_by,
          business_date,
          shift_id,
          created_at
        )

        VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        Number(batch.customer_id),

        batch.sale_id ?? null,

        newPaymentMethod,

        newNotes,

        batch.created_by ?? null,

        correctionBusinessDate,

        openShift?.id ?? null,

        batch.created_at,
      );

    const newBatchId = Number(newBatchResult.lastInsertRowid);

    // تعليم العملية القديمة بأنها استبدلت
    db.prepare(
      `
      UPDATE customer_payment_batches
      SET
        cancelled_at =
          CURRENT_TIMESTAMP,

        cancelled_by = ?,

        cancelled_shift_id = ?,

        cancel_reason = ?,

        replacement_batch_id = ?

      WHERE id = ?
      `,
    ).run(
      actorId,
      openShift?.id ?? null,
      'تم تعديل دفعة العميل',
      newBatchId,
      batchId,
    );

    const insertPayment = db.prepare(`
      INSERT INTO customer_payments (
        customer_id,
        sale_id,
        batch_id,
        amount,
        payment_method,
        notes
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const updateSale = db.prepare(`
      UPDATE sales
      SET
        paid = ?,
        remaining_amount = ?,
        payment_status = ?
      WHERE id = ?
    `);

    let totalPaid = 0;

    const newAllocations: Array<{
      sale_id: number;
      amount: number;
    }> = [];

    if (specificSaleId) {
      const sale = db
        .prepare(
          `
          SELECT *
          FROM sales
          WHERE id = ?
            AND customer_id = ?
            AND IFNULL(
              type,
              'sale'
            ) IN (
              'sale',
              'opening_balance'
            )
            AND cancelled_at IS NULL
          LIMIT 1
          `,
        )
        .get(specificSaleId, Number(batch.customer_id)) as any;

      if (!sale) {
        throw new Error('الفاتورة المرتبطة بالدفعة غير موجودة');
      }

      const remaining = Number(sale.remaining_amount || 0);

      if (amountInput > remaining + 0.0001) {
        throw new Error('مبلغ الدفعة المعدل أكبر من المتبقي على الفاتورة');
      }

      const newPaid = Math.min(
        Number(sale.grand_total || 0),
        Number(sale.paid || 0) + amountInput,
      );

      const newRemaining = Math.max(0, remaining - amountInput);

      const newStatus =
        newRemaining === 0 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

      updateSale.run(newPaid, newRemaining, newStatus, specificSaleId);

      insertPayment.run(
        Number(batch.customer_id),
        specificSaleId,
        newBatchId,
        amountInput,
        newPaymentMethod,
        newNotes || `دفعة معدلة على فاتورة بيع رقم ${specificSaleId}`,
      );

      totalPaid = amountInput;

      newAllocations.push({
        sale_id: specificSaleId,
        amount: amountInput,
      });
    } else {
      let remainingPayment = amountInput;

      const openSales = db
        .prepare(
          `
          SELECT *
          FROM sales
          WHERE customer_id = ?
          AND IFNULL(
            type,
            'sale'
          ) IN (
            'sale',
            'opening_balance'
          )
            AND cancelled_at IS NULL
            AND remaining_amount > 0
          ORDER BY id ASC
          `,
        )
        .all(Number(batch.customer_id)) as any[];

      for (const sale of openSales) {
        if (remainingPayment <= 0.0001) {
          break;
        }

        const saleRemaining = Number(sale.remaining_amount || 0);

        const payNow = Math.min(remainingPayment, saleRemaining);

        if (payNow <= 0) {
          continue;
        }

        const newPaid = Math.min(
          Number(sale.grand_total || 0),
          Number(sale.paid || 0) + payNow,
        );

        const newRemaining = Math.max(0, saleRemaining - payNow);

        const newStatus =
          newRemaining === 0 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

        updateSale.run(newPaid, newRemaining, newStatus, sale.id);

        insertPayment.run(
          Number(batch.customer_id),
          Number(sale.id),
          newBatchId,
          payNow,
          newPaymentMethod,
          newNotes || `دفعة معدلة موزعة على فاتورة بيع رقم ${sale.id}`,
        );

        totalPaid += payNow;
        remainingPayment -= payNow;

        newAllocations.push({
          sale_id: Number(sale.id),
          amount: payNow,
        });
      }

      if (remainingPayment > 0.0001) {
        throw new Error('تعذر توزيع كامل مبلغ الدفعة المعدلة');
      }
    }

    if (Math.abs(totalPaid - amountInput) > 0.01) {
      throw new Error('تعذر تسجيل مبلغ الدفعة المعدل بالكامل');
    }

    db.prepare(
      `
      UPDATE customer_payment_batches
      SET amount = ?
      WHERE id = ?
      `,
    ).run(totalPaid, newBatchId);

    db.prepare(
      `
      UPDATE customers
      SET
        balance = MAX(
          IFNULL(balance, 0) - ?,
          0
        ),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
      `,
    ).run(totalPaid, Number(batch.customer_id));

    /*
     * أولًا نسجل الدفعة الجديدة.
     *
     * الترتيب مهم لو الحساب القديم
     * والجديد هما نفس الحساب:
     * الدفعة الجديدة تدخل أولًا،
     * ثم نعكس القديمة.
     */
    createCashMovement({
      type: 'customer_payment',

      direction: 'in',

      amount: totalPaid,

      payment_method: newPaymentMethod,

      reference_id: newBatchId,

      reference_type: 'customer_payment',

      notes: newNotes || 'دفعة عميل معدلة',

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: openShift?.id ?? null,
    });

    /*
     * لا نلغي حركة الدفعة التاريخية.
     * نسجل عكسها في الشفت الحالي.
     */
    createCashMovement({
      type: 'customer_payment',

      direction: 'out',

      amount: oldTotal,

      payment_method: oldAccount,

      reference_id: batchId,

      reference_type: 'customer_payment_update_reverse',

      notes: `عكس دفعة عميل قديمة بسبب التعديل #${batchId}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: openShift?.id ?? null,
    });

    return {
      success: true,

      replaced_batch_id: batchId,
      batch_id: newBatchId,

      customer_id: Number(batch.customer_id),

      old_amount: oldTotal,
      new_amount: totalPaid,

      payment_method: newPaymentMethod,

      allocations: newAllocations,

      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function getCustomerStatement(
  customerId: number,
  actorId?: number | null,
) {
  const db = getDb();
  const id = Number(customerId);

  if (!id) {
    throw new Error('Customer ID is required');
  }

  const customer = db
    .prepare(
      `
      SELECT *
      FROM customers
      WHERE id = ?
      LIMIT 1
    `,
    )
    .get(id) as any;

  if (!customer) {
    throw new Error('العميل غير موجود');
  }

  const sales = db
    .prepare(
      `
      SELECT *
      FROM sales
      WHERE customer_id = ?
        AND IFNULL(
          type,
          'sale'
        ) IN (
          'sale',
          'opening_balance'
        )
      ORDER BY created_at DESC, id DESC
    `,
    )
    .all(id) as any[];

  const payments = db
    .prepare(
      `
    SELECT
      cp.*,

      b.amount AS batch_amount,
      b.payment_method AS batch_payment_method,
      b.notes AS batch_notes,
      b.created_by AS batch_created_by,
      b.shift_id AS batch_shift_id,
      b.created_at AS batch_created_at,
      b.cancelled_at AS batch_cancelled_at,
      b.cancelled_by AS batch_cancelled_by,
      b.cancel_reason AS batch_cancel_reason,
      b.replacement_batch_id,

      CASE
        WHEN b.id IS NULL THEN 0

        WHEN b.created_by = ?
          AND datetime(b.created_at)
            BETWEEN datetime('now', '-24 hours')
            AND datetime('now')
        THEN 0

        ELSE 1
      END AS batch_requires_admin_password,

      CASE
        WHEN b.id IS NOT NULL
          AND b.cancelled_at IS NULL

          AND NOT EXISTS (
            SELECT 1

            FROM customer_payments newer

            LEFT JOIN customer_payment_batches newer_batch
              ON newer_batch.id = newer.batch_id

            WHERE newer.customer_id = cp.customer_id

              AND newer.id > (
                SELECT IFNULL(
                  MAX(current_cp.id),
                  0
                )

                FROM customer_payments current_cp

                WHERE current_cp.batch_id = b.id
              )

              AND (
                newer.batch_id IS NOT NULL

                OR (
                  IFNULL(newer.notes, '') NOT LIKE
                    'تسوية مديونية بسبب مرتجع%'

                  AND IFNULL(newer.notes, '') NOT LIKE
                    'تسوية مديونية بسبب استبدال%'
                )
              )

              AND (
                newer.batch_id IS NULL
                OR newer_batch.cancelled_at IS NULL
              )
          )

          AND NOT EXISTS (
            SELECT 1

            FROM sale_returns newer_return

            WHERE newer_return.original_sale_id IN (
              SELECT current_payment.sale_id

              FROM customer_payments current_payment

              WHERE current_payment.batch_id = b.id
            )

              AND datetime(newer_return.created_at) >=
                  datetime(b.created_at)
          )

          AND NOT EXISTS (
            SELECT 1

            FROM sale_exchanges newer_exchange

            WHERE newer_exchange.original_sale_id IN (
              SELECT current_payment.sale_id

              FROM customer_payments current_payment

              WHERE current_payment.batch_id = b.id
            )

              AND datetime(newer_exchange.created_at) >=
                  datetime(b.created_at)
          )

        THEN 1

        ELSE 0
      END AS batch_is_latest_mutable

    FROM customer_payments cp

    LEFT JOIN customer_payment_batches b
      ON b.id = cp.batch_id

    WHERE cp.customer_id = ?

    ORDER BY cp.created_at DESC, cp.id DESC
    `,
    )
    .all(Number(actorId || 0), id) as any[];

  function isInternalSettlement(payment: any) {
    if (payment.batch_id) return false;

    const notes = String(payment.notes || '').trim();

    return (
      notes.startsWith('تسوية مديونية بسبب مرتجع') ||
      notes.startsWith('تسوية مديونية بسبب استبدال')
    );
  }

  function isCancelledPaymentBatch(payment: any) {
    return Boolean(payment.batch_id && payment.batch_cancelled_at);
  }

  const normalPaymentsBySale = new Map<number, number>();

  for (const payment of payments) {
    if (isInternalSettlement(payment) || isCancelledPaymentBatch(payment)) {
      continue;
    }

    const saleId = Number(payment.sale_id || 0);
    const amount = Number(payment.amount || 0);

    if (!saleId || amount <= 0) continue;

    normalPaymentsBySale.set(
      saleId,
      Number(normalPaymentsBySale.get(saleId) || 0) + amount,
    );
  }

  const saleEntries = sales.map((sale) => {
    const isOpeningBalance = String(sale.type || 'sale') === 'opening_balance';

    return {
      id: `sale-${sale.id}`,

      type: 'sale',

      title: isOpeningBalance
        ? `رصيد افتتاحي مستحق #${sale.id}`
        : sale.cancelled_at
          ? `فاتورة بيع #${sale.id} - ملغاة`
          : `فاتورة بيع #${sale.id}`,

      debit: sale.cancelled_at ? 0 : Number(sale.grand_total || 0),

      credit: 0,

      sale_id: sale.id,

      payment_status: sale.payment_status,

      due_date: sale.due_date ?? null,

      notes: sale.cancelled_at
        ? sale.cancel_reason || 'فاتورة ملغاة'
        : sale.notes,

      created_at: sale.created_at,
    };
  });

  const initialPaymentEntries = sales
    .filter((sale) => !sale.cancelled_at)
    .map((sale) => {
      const normalLaterPaid = Number(
        normalPaymentsBySale.get(Number(sale.id)) || 0,
      );

      const initialPaid = Math.max(0, Number(sale.paid || 0) - normalLaterPaid);

      return {
        sale,
        initialPaid,
      };
    })
    .filter((item) => item.initialPaid > 0)
    .map(({ sale, initialPaid }) => ({
      id: `sale-paid-${sale.id}`,
      type: 'payment',
      title: `دفعة وقت البيع على فاتورة #${sale.id}`,
      debit: 0,
      credit: initialPaid,
      sale_id: sale.id,
      payment_method: sale.payment_method,
      notes: 'دفعة مسجلة وقت إنشاء الفاتورة',
      created_at: sale.created_at,
    }));

  const batchPayments = new Map<number, any[]>();

  const standalonePayments: any[] = [];

  for (const payment of payments) {
    if (isInternalSettlement(payment)) continue;

    const batchId = Number(payment.batch_id || 0);

    if (!batchId) {
      standalonePayments.push(payment);
      continue;
    }

    const current = batchPayments.get(batchId) || [];

    current.push(payment);

    batchPayments.set(batchId, current);
  }

  const batchPaymentEntries = Array.from(batchPayments.entries()).map(
    ([batchId, rows]) => {
      const first = rows[0];

      const cancelled = Boolean(first.batch_cancelled_at);

      const replaced = Boolean(first.replacement_batch_id);

      const allocations = rows.map((row) => ({
        sale_id: Number(row.sale_id),

        amount: roundMoney(row.amount),
      }));

      const totalAmount =
        Number(first.batch_amount || 0) ||
        allocations.reduce((sum, item) => sum + item.amount, 0);

      const invoicesText = allocations
        .map((item) => `#${item.sale_id}: ${item.amount} ج.م`)
        .join('، ');

      return {
        id: `payment-batch-${batchId}`,

        type: 'payment',

        title: replaced
          ? 'دفعة عميل - تم تعديلها'
          : cancelled
            ? 'دفعة عميل - ملغاة'
            : 'دفعة عميل',

        debit: 0,

        credit: cancelled ? 0 : totalAmount,

        batch_id: batchId,
        batch_shift_id:
          first.batch_shift_id == null ? null : Number(first.batch_shift_id),
        batch_created_by:
          first.batch_created_by == null
            ? null
            : Number(first.batch_created_by),

        requires_admin_password: Boolean(first.batch_requires_admin_password),

        is_latest_mutable_batch: Boolean(first.batch_is_latest_mutable),

        payment_method: first.batch_payment_method || first.payment_method,

        notes: cancelled
          ? first.batch_cancel_reason || 'دفعة ملغاة'
          : first.batch_notes || first.notes,

        cancelled_at: first.batch_cancelled_at ?? null,

        replacement_batch_id: first.replacement_batch_id ?? null,

        allocations,

        allocations_text: invoicesText,

        created_at: first.batch_created_at || first.created_at,
      };
    },
  );

  const standalonePaymentEntries = standalonePayments.map((payment) => ({
    id: `payment-${payment.id}`,
    type: 'payment',
    title: payment.sale_id
      ? `دفعة على فاتورة #${payment.sale_id}`
      : 'دفعة عميل',
    debit: 0,
    credit: Number(payment.amount || 0),
    sale_id: payment.sale_id,
    batch_id: null,
    payment_method: payment.payment_method,
    notes: payment.notes,
    cancelled_at: null,
    created_at: payment.created_at,
  }));

  const adjustments = db
    .prepare(
      `
      SELECT
        'return' AS kind,
        sr.id,
        sr.original_sale_id AS sale_id,
        -sr.refund_amount AS difference_amount,
        0 AS cash_collection_amount,
        COALESCE(
          sr.cash_refund_amount,
          (
            SELECT SUM(cm.amount)
            FROM cash_movements cm
            WHERE cm.type = 'sale_return'
              AND cm.direction = 'out'
              AND cm.reference_type = 'sale_return'
              AND cm.reference_id = sr.id
              AND cm.cancelled_at IS NULL
          ),
          0
        ) AS cash_refund_amount,
        sr.payment_method,
        sr.reason,
        sr.created_at,
        COALESCE(sr.cancelled_at, s.cancelled_at) AS cancelled_at,
        COALESCE(sr.cancel_reason, s.cancel_reason) AS cancel_reason
      FROM sale_returns sr
      JOIN sales s ON s.id = sr.original_sale_id
      WHERE s.customer_id = ?
        AND IFNULL(s.type, 'sale') = 'sale'

      UNION ALL

      SELECT
        'exchange' AS kind,
        se.id,
        se.original_sale_id AS sale_id,
        se.difference_amount,
        se.cash_collection_amount,
        se.cash_refund_amount,
        se.payment_method,
        se.reason,
        se.created_at,
        COALESCE(se.cancelled_at, s.cancelled_at) AS cancelled_at,
        COALESCE(se.cancel_reason, s.cancel_reason) AS cancel_reason
      FROM sale_exchanges se
      JOIN sales s ON s.id = se.original_sale_id
      WHERE s.customer_id = ?
        AND IFNULL(s.type, 'sale') = 'sale'
      `,
    )
    .all(id, id) as any[];

  const adjustmentEntries = adjustments.flatMap((row) => {
    const isReturn = row.kind === 'return';
    const label = isReturn ? 'مرتجع' : 'استبدال';
    const prefix = isReturn ? 'RET' : 'EXC';
    const code = `${prefix}-${String(row.id).padStart(5, '0')}`;
    const cancelled = Boolean(row.cancelled_at);
    const suffix = cancelled ? ' - ملغي' : '';

    const difference = Number(row.difference_amount || 0);
    const collected = Number(row.cash_collection_amount || 0);
    const refunded = Number(row.cash_refund_amount || 0);

    const common = {
      sale_id: Number(row.sale_id),
      batch_id: null,
      cancelled_at: row.cancelled_at ?? null,
      notes: cancelled
        ? row.cancel_reason || 'عملية ملغاة'
        : row.reason || null,
      created_at: row.created_at,
    };

    return [
      {
        ...common,
        id: `${row.kind}-${row.id}`,
        type: 'adjustment',
        title: `${label} ${code} على فاتورة #${row.sale_id}${suffix}`,
        debit: cancelled ? 0 : Math.max(0, difference),
        credit: cancelled ? 0 : Math.max(0, -difference),
      },
      ...(collected > 0 || refunded > 0
        ? [
            {
              ...common,
              id: `${row.kind}-cash-${row.id}`,
              type: 'payment',
              title: `${
                collected > 0 ? 'تحصيل فرق' : 'رد مبلغ'
              } ${label} ${code}${suffix}`,
              debit: cancelled ? 0 : refunded,
              credit: cancelled ? 0 : collected,
              payment_method: row.payment_method,
            },
          ]
        : []),
    ];
  });

  const paymentEntries = [...batchPaymentEntries, ...standalonePaymentEntries];

  const entries = [
    ...saleEntries,
    ...initialPaymentEntries,
    ...paymentEntries,
    ...adjustmentEntries,
  ].sort(
    (a, b) =>
      (parseStoredUtcTimestamp(b.created_at) ?? -Infinity) -
      (parseStoredUtcTimestamp(a.created_at) ?? -Infinity),
  );

  const totalSales = entries.reduce((sum, entry) => {
    if (entry.type !== 'sale' && entry.type !== 'adjustment') {
      return sum;
    }

    return sum + Number(entry.debit || 0) - Number(entry.credit || 0);
  }, 0);

  const totalPaid = entries.reduce((sum, entry) => {
    if (entry.type !== 'payment') return sum;

    return sum + Number(entry.credit || 0) - Number(entry.debit || 0);
  }, 0);

  const openSales = sales.filter(
    (sale) => !sale.cancelled_at && Number(sale.remaining_amount || 0) > 0,
  );

  const aging = getAgingSummaryForCustomer(id);

  const due = getCustomerDueSummary(id);

  const balance = Number(customer.balance || 0);

  const creditLimit =
    customer.credit_limit == null ? null : Number(customer.credit_limit);

  const credit = {
    credit_limit: creditLimit,

    unlimited: creditLimit === null,

    current_debt: balance,

    available_credit:
      creditLimit === null
        ? null
        : Math.max(
            0,

            roundMoney(creditLimit - balance),
          ),

    over_limit: creditLimit !== null && balance > creditLimit + 0.0001,
  };

  return {
    customer,
    sales,
    payments,
    entries,
    summary: {
      total_sales: roundMoney(totalSales),
      total_paid: roundMoney(totalPaid),
      balance: roundMoney(customer.balance),
      open_sales: openSales.length,
      aging,
      due,
      credit,
    },
  };
}
