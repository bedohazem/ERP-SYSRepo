import { refundLinkedTransferFee } from './expense.repo';
import {
  recordLinkedTransferFee,
  resolveOutgoingTransferFee,
} from './supplier-transfer-fees.repo';
import {
  applyTransferFeeCorrection,
  planTransferFeeCorrection,
} from './transfer-fee-corrections.repo';
import {
  assertCashierAccountAccess,
  getPaymentMethodSettings,
  getPaymentMethodCatalog,
  assertFinancialAccountOpen,
} from './payment-method-settings.repo';
import {
  configuredAccountLabel,
  paymentAccountOptions,
} from '../../../shared/payment-method-settings';
import {
  isRegisteredCustomFinancialAccount,
  getFinancialAccount,
} from './financial-accounts.repo';
import { getDb } from '../db';
import type { OperationDateBasis } from '../operation-date-sql';
import { createCriticalActivityLog } from './activity.repo';
import { getShiftBusinessDate } from '../shift-business-date';
import { roundFinancial } from '../../../shared/money';
import {
  CASH_ACCOUNT_LABELS,
  resolveCashAccountKey,
  type CashAccountKey as SharedCashAccountKey,
} from '../../../shared/cash-accounts';
import { getCashMovementDisplayNotes } from './cash-movement-description';

export type CashMovementInput = {
  type:
    | 'sale'
    | 'sale_return'
    | 'sale_exchange'
    | 'purchase_return'
    | 'customer_payment'
    | 'supplier_payment'
    | 'liability_payment'
    | 'expense'
    | 'withdraw'
    | 'deposit'
    | 'transfer'
    | 'shift_adjustment';

  direction: 'in' | 'out';

  amount: number;

  payment_method?: string;

  reference_id?: number | null;
  reference_type?: string | null;

  notes?: string | null;

  created_by?: number | null;
  business_date?: string | null;
  shift_id?: number | null;
};

export type CashFilterInput = {
  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;

  type?: string;
  types?: string[];

  direction?: 'all' | 'in' | 'out';
  directions?: string[];

  payment_method?: string;
  payment_methods?: string[];
  exclude_payment_methods?: string[];
  search?: string;
  reference_type?: string;
  created_by?: number | null;
  shift_id?: number | null;
  include_corrected?: boolean;
  limit?: number;
  offset?: number;
};

export type CashAccountKey = SharedCashAccountKey | string;

export type CashTransferInput = {
  from_account: string;
  to_account: string;
  amount: number;
  // لو غير محددة تُحسب من إعدادات حساب المصدر.
  transfer_fee?: number;
  notes?: string | null;
  created_by?: number | null;
  business_date?: string | null;
  shift_id?: number | null;
};

export type CashDayCloseInput = {
  business_date: string;
  counted_amount: number;
  carry_over_amount?: number;
  target_account?: string;
  closed_by?: number | null;
};

const LEGACY_UPDATED_MOVEMENT_EXISTS_SQL = `
  EXISTS (
    SELECT 1
    FROM cash_movements correction_reverse
    WHERE correction_reverse.id > cm.id
      AND correction_reverse.type = cm.type
      AND correction_reverse.reference_id = cm.reference_id
      AND cm.reference_id IS NOT NULL
      AND correction_reverse.payment_method = cm.payment_method
      AND IFNULL(correction_reverse.reference_type, '')
        LIKE '%_update_reverse'
  )
`;

export function resolveCashAccount(value?: string | null): CashAccountKey {
  if (isRegisteredCustomFinancialAccount(value)) return value;
  return resolveCashAccountKey(value);
}

function normalizeLegacyCashMovementAccounts() {
  const db = getDb();

  db.prepare(
    `
    UPDATE cash_movements
    SET payment_method = CASE
      WHEN payment_method IS NULL OR TRIM(payment_method) = '' THEN 'store_cash'
      WHEN payment_method = 'cash' THEN 'store_cash'
      WHEN payment_method = 'card' THEN 'fawry_machine'
      WHEN payment_method = 'wallet' THEN 'owner_vodafone'
      WHEN payment_method IN ('bank', 'bank_transfer') THEN 'owner_bank'
      ELSE payment_method
    END
    WHERE payment_method IS NULL
       OR TRIM(payment_method) = ''
       OR payment_method IN ('cash', 'card', 'wallet', 'bank', 'bank_transfer')
  `,
  ).run();
}

function getAccountBalance(account: string) {
  const db = getDb();
  normalizeLegacyCashMovementAccounts();
  const safeAccount = resolveCashAccount(account);

  const row = db
    .prepare(
      `
      SELECT
        IFNULL(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END), 0) AS total_in,
        IFNULL(SUM(CASE WHEN direction = 'out' THEN amount ELSE 0 END), 0) AS total_out
      FROM cash_movements
      WHERE payment_method = ?
       AND cancelled_at IS NULL
    `,
    )
    .get(safeAccount) as { total_in: number; total_out: number } | undefined;

  return roundFinancial(
    Number(row?.total_in || 0) - Number(row?.total_out || 0),
  );
}

function getAccountLabel(account: CashAccountKey) {
  if (isRegisteredCustomFinancialAccount(account))
    return getFinancialAccount(account).name;
  return (
    configuredAccountLabel(getPaymentMethodSettings(), account) ??
    CASH_ACCOUNT_LABELS[resolveCashAccountKey(account)]
  );
}

const cashAccountingDateSql =
  "COALESCE(NULLIF(cm.business_date, ''), erp_business_date(cm.created_at))";

function buildCashWhere(
  input?: CashFilterInput,
  options?: {
    activeOnly?: boolean;
    hideCorrectedHistory?: boolean;
  },
) {
  const where: string[] = options?.activeOnly
    ? [`cm.cancelled_at IS NULL`]
    : [];
  const params: any[] = [];

  const dateBasis = input?.date_basis ?? 'business';

  if (dateBasis !== 'created' && dateBasis !== 'business') {
    throw new Error('Invalid cash date basis');
  }

  const dateSql =
    dateBasis === 'created'
      ? 'erp_business_date(cm.created_at)'
      : cashAccountingDateSql;

  if (input?.date_from) {
    where.push(dateSql + ' >= ?');
    params.push(input.date_from);
  }

  if (input?.date_to) {
    where.push(dateSql + ' <= ?');
    params.push(input.date_to);
  }

  const selectedTypes = Array.from(
    new Set(
      Array.isArray(input?.types)
        ? input.types
            .map((value) => String(value || '').trim())
            .filter((value) => Boolean(value) && value !== 'all')
        : [],
    ),
  );

  if (selectedTypes.length > 0) {
    const placeholders = selectedTypes.map(() => '?').join(', ');

    where.push(`cm.type IN (${placeholders})`);

    params.push(...selectedTypes);
  } else if (input?.type && input.type !== 'all') {
    where.push(`cm.type = ?`);
    params.push(input.type);
  }

  const selectedDirections = Array.from(
    new Set(
      Array.isArray(input?.directions)
        ? input.directions.filter((value) => value === 'in' || value === 'out')
        : [],
    ),
  );

  if (selectedDirections.length > 0) {
    const placeholders = selectedDirections.map(() => '?').join(', ');

    where.push(`cm.direction IN (${placeholders})`);

    params.push(...selectedDirections);
  } else if (input?.direction && input.direction !== 'all') {
    where.push(`cm.direction = ?`);
    params.push(input.direction);
  }

  const selectedPaymentMethods = Array.from(
    new Set(
      Array.isArray(input?.payment_methods)
        ? input.payment_methods
            .map((value) => String(value || '').trim())
            .filter((value) => Boolean(value) && value !== 'all')
            .map((value) => resolveCashAccount(value))
        : [],
    ),
  );

  if (selectedPaymentMethods.length > 0) {
    const placeholders = selectedPaymentMethods.map(() => '?').join(', ');

    where.push(`cm.payment_method IN (${placeholders})`);

    params.push(...selectedPaymentMethods);
  } else if (input?.payment_method && input.payment_method !== 'all') {
    where.push(`cm.payment_method = ?`);

    params.push(resolveCashAccount(input.payment_method));
  }

  const excludedPaymentMethods = Array.from(
    new Set(
      Array.isArray(input?.exclude_payment_methods)
        ? input.exclude_payment_methods
            .map((value) => String(value || '').trim())
            .filter(Boolean)
            .map((value) => resolveCashAccount(value))
        : [],
    ),
  );

  if (excludedPaymentMethods.length > 0) {
    const placeholders = excludedPaymentMethods.map(() => '?').join(', ');

    where.push(`cm.payment_method NOT IN (${placeholders})`);

    params.push(...excludedPaymentMethods);
  }

  if (input?.reference_type && input.reference_type !== 'all') {
    where.push(`cm.reference_type = ?`);
    params.push(input.reference_type);
  }

  if (input?.created_by) {
    where.push(`cm.created_by = ?`);
    params.push(Number(input.created_by));
  }

  if (input?.shift_id != null) {
    const shiftId = input.shift_id;

    if (!Number.isSafeInteger(shiftId) || shiftId < 0) {
      throw new Error('Invalid cash shift filter');
    }

    if (shiftId === 0) {
      where.push('IFNULL(cm.shift_id, 0) = 0');
    } else {
      where.push('cm.shift_id = ?');
      params.push(shiftId);
    }
  }

  if (input?.search?.trim()) {
    where.push(`(
      cm.notes LIKE ?
      OR cm.type LIKE ?
      OR cm.payment_method LIKE ?
      OR u.name LIKE ?
      OR u.username LIKE ?
    )`);

    const search = `%${input.search.trim()}%`;
    params.push(search, search, search, search, search);
  }

  if (
    options?.hideCorrectedHistory === true &&
    input?.include_corrected !== true
  ) {
    where.push(`
      (
        /*
         * الحركة الأصلية الملغاة
         * تظل ظاهرة في السجل.
         */
        cm.cancelled_at IS NOT NULL

        OR

        (
          /*
           * الحركة التي تم استبدالها بتعديل
           * لا تظهر في العرض الطبيعي.
           */
          IFNULL(cm.replacement_movement_id, 0) = 0

          /*
           * نخفي حركة العكس الفنية.
           */
          AND IFNULL(cm.reference_type, '') NOT LIKE '%_reverse'

          /*
           * دعم الحركات القديمة التي تم تعديلها
           * قبل إضافة replacement_movement_id.
           */
          AND NOT ${LEGACY_UPDATED_MOVEMENT_EXISTS_SQL}
        )
      )
    `);
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

export function createCashMovement(input: CashMovementInput) {
  const db = getDb();

  const amount = roundFinancial(input.amount);
  const type = String(input.type || '').trim();
  const direction = input.direction;
  const account = resolveCashAccount(input.payment_method || 'store_cash');
  if (input.created_by != null) {
    const actor = db
      .prepare('SELECT role FROM users WHERE id=?')
      .get(input.created_by) as { role: string } | undefined;
    if (actor && actor.role !== 'admin' && account !== 'store_safe')
      assertCashierAccountAccess(actor.role, [account]);
  }

  const shiftId = Number(input.shift_id || 0);

  const businessDate =
    shiftId > 0
      ? getShiftBusinessDate(shiftId)
      : input.business_date
        ? normalizeBusinessDate(input.business_date)
        : null;

  if (!type) {
    throw new Error('نوع حركة الخزنة مطلوب');
  }

  if (direction !== 'in' && direction !== 'out') {
    throw new Error('اتجاه حركة الخزنة غير صحيح');
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('مبلغ حركة الخزنة غير صحيح');
  }

  if (direction === 'out') {
    const currentBalance = getAccountBalance(account);

    if (amount > currentBalance) {
      throw new Error(
        `لا يمكن إتمام العملية: رصيد ${getAccountLabel(account)} غير كافٍ. الرصيد الحالي ${roundFinancial(currentBalance)} ج.م والمطلوب ${amount} ج.م`,
      );
    }
  }

  const tx = db.transaction(() => {
    const result = db
      .prepare(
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
        shift_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        type,
        amount,
        direction,
        account,
        input.reference_id ?? null,
        input.reference_type ?? null,
        input.notes ?? null,
        input.created_by ?? null,
        businessDate,
        input.shift_id ?? null,
      );

    const movementId = Number(result.lastInsertRowid);

    createCriticalActivityLog({
      user_id: input.created_by ?? null,

      action: direction === 'in' ? 'cash_in' : 'cash_out',

      entity: 'cash_movements',

      entity_id: movementId,

      details: JSON.stringify({
        type,
        amount,
        direction,

        payment_method: account,

        notes: input.notes ?? null,

        business_date: businessDate,

        shift_id: input.shift_id ?? null,
      }),
    });

    return result;
  });

  return tx();
}

export function getCashSummary(input?: CashFilterInput) {
  const db = getDb();
  normalizeLegacyCashMovementAccounts();
  const { whereSql, params } = buildCashWhere(input, {
    activeOnly: true,
  });

  const row = db
    .prepare(
      `
      SELECT
        IFNULL(SUM(CASE WHEN cm.direction = 'in' THEN cm.amount ELSE 0 END), 0) AS total_in,
        IFNULL(SUM(CASE WHEN cm.direction = 'out' THEN cm.amount ELSE 0 END), 0) AS total_out,
        COUNT(*) AS movements_count
      FROM cash_movements cm
      LEFT JOIN users u ON u.id = cm.created_by
      ${whereSql}
    `,
    )
    .get(...params) as {
    total_in: number;
    total_out: number;
    movements_count: number;
  };

  const rawTotalIn = Number(row.total_in || 0);

  const rawTotalOut = Number(row.total_out || 0);

  const totalIn = roundFinancial(rawTotalIn);

  const totalOut = roundFinancial(rawTotalOut);

  return {
    total_in: totalIn,

    total_out: totalOut,

    balance: roundFinancial(rawTotalIn - rawTotalOut),

    movements_count: Number(row.movements_count || 0),
  };
}

// ERP_FINANCIAL_HARDENING_V22E
// Ledger visibility is independent of payment enablement. Zero-balance accounts remain visible.
export function getCashAccountBalances(role: string) {
  const settings = getPaymentMethodCatalog();
  const options = paymentAccountOptions(settings, role, 'cash');
  if (options.length === 0) return [];
  const codes = options.map((option) => option.value);
  // Normalize the same legacy aliases used by getCashSummary, without writing on this read path.
  const rows = getDb()
    .prepare(
      `
    SELECT account,
      IFNULL(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END), 0) AS total_in,
      IFNULL(SUM(CASE WHEN direction = 'out' THEN amount ELSE 0 END), 0) AS total_out,
      COUNT(*) AS movements_count
    FROM (
      SELECT CASE
        WHEN payment_method IS NULL OR TRIM(payment_method) = '' THEN 'store_cash'
        WHEN payment_method = 'cash' THEN 'store_cash'
        WHEN payment_method = 'card' THEN 'fawry_machine'
        WHEN payment_method = 'wallet' THEN 'owner_vodafone'
        WHEN payment_method IN ('bank', 'bank_transfer') THEN 'owner_bank'
        ELSE payment_method END AS account, direction, amount
      FROM cash_movements WHERE cancelled_at IS NULL
    ) ledger
    WHERE account IN (${codes.map(() => '?').join(',')})
    GROUP BY account
  `,
    )
    .all(...codes) as Array<{
    account: string;
    total_in: number;
    total_out: number;
    movements_count: number;
  }>;
  const byCode = new Map(rows.map((row) => [row.account, row]));
  return options.map((option) => {
    const row = byCode.get(option.value);
    const rawIn = Number(row?.total_in ?? 0);
    const rawOut = Number(row?.total_out ?? 0);
    return {
      ...option,
      total_in: roundFinancial(rawIn),
      total_out: roundFinancial(rawOut),
      balance: roundFinancial(rawIn - rawOut),
      movements_count: Number(row?.movements_count ?? 0),
    };
  });
}

export function listCashMovements(input?: CashFilterInput) {
  const db = getDb();

  normalizeLegacyCashMovementAccounts();

  const { whereSql, params } = buildCashWhere(input, {
    hideCorrectedHistory: true,
  });

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);

  const offset = Math.max(Number(input?.offset || 0), 0);

  const rows = db
    .prepare(
      `
      SELECT
        cm.*,
        ${cashAccountingDateSql} AS accounting_date,

        u.name AS created_by_name,

        CASE
          WHEN cm.cancelled_at IS NOT NULL
            THEN 1

          WHEN IFNULL(cm.replacement_movement_id, 0) > 0
            THEN 1

          WHEN IFNULL(cm.reference_type, '') LIKE '%_reverse'
            THEN 1

          WHEN ${LEGACY_UPDATED_MOVEMENT_EXISTS_SQL}
            THEN 1

          ELSE 0
        END AS is_corrected_history,

        CASE
          WHEN cm.type = 'transfer'
            AND cm.direction = 'out'
            AND cm.reference_type =
              'cash_transfer'

          THEN (
            SELECT
              transfer_in.payment_method

            FROM cash_movements
              transfer_in

            WHERE transfer_in.type =
              'transfer'

              AND transfer_in.direction =
                'in'

              AND transfer_in.reference_type =
                'cash_transfer'

              AND transfer_in.reference_id =
                cm.id

              AND transfer_in.cancelled_at
                IS NULL

            ORDER BY transfer_in.id ASC

            LIMIT 1
          )

          ELSE NULL
        END AS transfer_to_account,

        (
          SELECT fee.amount
          FROM expenses fee
          WHERE fee.id = cm.transfer_fee_expense_id
            AND fee.cancelled_at IS NULL
        ) AS transfer_fee

      FROM cash_movements cm
      LEFT JOIN users u ON u.id = cm.created_by
      ${whereSql}
      ORDER BY cm.id DESC
      LIMIT ?
      OFFSET ?
    `,
    )

    .all(...params, limit, offset) as Array<{
    id: number;
    type: string;
    direction: 'in' | 'out';
    amount: number;
    payment_method: string;
    reference_id: number | null;
    reference_type: string | null;
    notes: string | null;
    created_by: number | null;
    created_at: string;
    created_by_name?: string | null;
    [key: string]: unknown;
  }>;

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM cash_movements cm
      LEFT JOIN users u ON u.id = cm.created_by
      ${whereSql}
    `,
    )
    .get(...params) as { total: number };

  return {
    rows: rows.map((row) => ({
      ...row,
      display_notes: getCashMovementDisplayNotes(db, row),
    })),
    total: Number(totalRow?.total || 0),
    limit,
    offset,
  };
}

export function createCashTransfer(input: CashTransferInput) {
  const db = getDb();
  normalizeLegacyCashMovementAccounts();

  const amount = roundFinancial(input.amount);
  const fromAccount = resolveCashAccount(input.from_account);
  const toAccount = resolveCashAccount(input.to_account);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('مبلغ التحويل غير صحيح');
  }

  if (fromAccount === toAccount) {
    throw new Error('لا يمكن التحويل لنفس الحساب');
  }

  const transferFee = resolveOutgoingTransferFee(
    fromAccount,
    amount,
    input.transfer_fee,
  );

  const fromBalance = getAccountBalance(fromAccount);

  if (roundFinancial(amount + transferFee) > fromBalance) {
    throw new Error(
      transferFee > 0
        ? 'المبلغ مع رسوم التحويل أكبر من رصيد الحساب'
        : 'المبلغ المسحوب أكبر من رصيد الحساب',
    );
  }

  const tx = db.transaction(() => {
    const outResult = createCashMovement({
      type: 'transfer',
      direction: 'out',
      amount,
      payment_method: fromAccount,
      reference_id: null,
      reference_type: 'cash_transfer',
      notes: input.notes || `تحويل من ${fromAccount} إلى ${toAccount}`,
      created_by: input.created_by ?? null,
      business_date: input.business_date ?? null,
      shift_id: input.shift_id ?? null,
    });

    const inResult = createCashMovement({
      type: 'transfer',
      direction: 'in',
      amount,
      payment_method: toAccount,
      reference_id: Number(outResult.lastInsertRowid || 0),
      reference_type: 'cash_transfer',
      notes: input.notes || `تحويل من ${fromAccount} إلى ${toAccount}`,
      created_by: input.created_by ?? null,
      business_date: input.business_date ?? null,
      shift_id: input.shift_id ?? null,
    });

    const transferFeeExpenseId = recordLinkedTransferFee({
      source: 'transfer',
      sourceId: Number(outResult.lastInsertRowid || 0),
      cashAmount: amount,
      fee: transferFee,
      account: fromAccount,
      actorId: Number(input.created_by || 0),
      businessDate: input.business_date || getCurrentBusinessDate(db),
      shiftId: input.shift_id ?? null,
    });

    return {
      ok: true,
      from_account: fromAccount,
      to_account: toAccount,
      amount,
      transfer_fee: transferFee,
      transfer_fee_expense_id: transferFeeExpenseId,
      out_id: Number(outResult.lastInsertRowid || 0),
      in_id: Number(inResult.lastInsertRowid || 0),
      shift_id: input.shift_id ?? null,
    };
  });

  return tx();
}

function getCurrentBusinessDate(db: ReturnType<typeof getDb>) {
  const row = db
    .prepare(
      `
      SELECT
        erp_business_date(CURRENT_TIMESTAMP)
          AS business_date
      `,
    )
    .get() as {
    business_date: string;
  };

  return String(row?.business_date || '');
}

function normalizeBusinessDate(value?: string | null) {
  const businessDate = String(value || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new Error('تاريخ تقفيل اليوم غير صحيح');
  }

  return businessDate;
}

export function getCashDayClosePreview(businessDateInput: string) {
  const db = getDb();

  normalizeLegacyCashMovementAccounts();

  const businessDate = normalizeBusinessDate(businessDateInput);

  const existingClosing = db
    .prepare(
      `
      SELECT
        c.*,
        u.name AS closed_by_name
      FROM cash_day_closings c
      LEFT JOIN users u ON u.id = c.closed_by
      WHERE c.business_date = ?
      LIMIT 1
    `,
    )
    .get(businessDate) as any;

  if (existingClosing) {
    const latestClosing = db
      .prepare(
        `
    SELECT id

    FROM cash_day_closings

    ORDER BY
      business_date DESC,
      id DESC

    LIMIT 1
    `,
      )
      .get() as
      | {
          id: number;
        }
      | undefined;

    const canManageClosing =
      Number(latestClosing?.id || 0) === Number(existingClosing.id);

    return {
      business_date: businessDate,
      already_closed: true,
      closing: existingClosing,
      can_manage_closing: canManageClosing,

      opening_drawer_balance: Number(
        existingClosing.opening_drawer_balance || 0,
      ),

      day_cash_in: Number(existingClosing.day_cash_in || 0),

      day_cash_out: Number(existingClosing.day_cash_out || 0),

      system_closing_balance: Number(
        existingClosing.system_closing_balance || 0,
      ),

      breakdown: [],
    };
  }

  const openingRow = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN direction = 'in' THEN amount
              WHEN direction = 'out' THEN -amount
              ELSE 0
            END
          ),
          0
        ) AS balance
      FROM cash_movements
      WHERE payment_method = 'store_cash'
      AND cancelled_at IS NULL
        AND COALESCE(
          NULLIF(business_date, ''),
          erp_business_date(created_at)
        ) < ?
    `,
    )
    .get(businessDate) as { balance: number } | undefined;

  const todayRow = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN direction = 'in' THEN amount
              ELSE 0
            END
          ),
          0
        ) AS total_in,

        IFNULL(
          SUM(
            CASE
              WHEN direction = 'out' THEN amount
              ELSE 0
            END
          ),
          0
        ) AS total_out

      FROM cash_movements

      WHERE payment_method = 'store_cash'
      AND cancelled_at IS NULL
        AND COALESCE(
          NULLIF(business_date, ''),
          erp_business_date(created_at)
        ) = ?
    `,
    )
    .get(businessDate) as
    | {
        total_in: number;
        total_out: number;
      }
    | undefined;

  const breakdown = db
    .prepare(
      `
      SELECT
        type,
        direction,
        IFNULL(SUM(amount), 0) AS total

      FROM cash_movements

      WHERE payment_method = 'store_cash'
      AND cancelled_at IS NULL
        AND COALESCE(
          NULLIF(business_date, ''),
          erp_business_date(created_at)
        ) = ?

      GROUP BY type, direction

      ORDER BY type ASC
    `,
    )
    .all(businessDate)
    .map((row: any) => ({
      type: row.type,
      direction: row.direction,
      total: Number(row.total || 0),
    }));

  const openingDrawerBalance = roundFinancial(Number(openingRow?.balance || 0));

  const dayCashIn = roundFinancial(Number(todayRow?.total_in || 0));

  const dayCashOut = roundFinancial(Number(todayRow?.total_out || 0));

  const systemClosingBalance = roundFinancial(
    openingDrawerBalance + dayCashIn - dayCashOut,
  );

  return {
    business_date: businessDate,
    already_closed: false,
    closing: null,
    can_manage_closing: false,

    opening_drawer_balance: openingDrawerBalance,
    day_cash_in: dayCashIn,
    day_cash_out: dayCashOut,
    system_closing_balance: systemClosingBalance,

    breakdown,
  };
}

export function closeCashDay(input: CashDayCloseInput) {
  const db = getDb();

  const businessDate = normalizeBusinessDate(input.business_date);

  const countedAmount = roundFinancial(Number(input.counted_amount || 0));

  const carryOverAmount = roundFinancial(Number(input.carry_over_amount || 0));

  if (!Number.isFinite(countedAmount) || countedAmount < 0) {
    throw new Error('قيمة الجرد الفعلي غير صحيحة');
  }

  if (!Number.isFinite(carryOverAmount) || carryOverAmount < 0) {
    throw new Error('المبلغ المتبقي في الدرج غير صحيح');
  }

  const targetAccount = resolveCashAccount(
    input.target_account || 'owner_cash',
  );

  if (!['owner_cash', 'owner_bank', 'owner_vodafone'].includes(targetAccount)) {
    throw new Error('حساب تحويل تقفيل اليوم غير صحيح');
  }

  const tx = db.transaction(() => {
    const preview = getCashDayClosePreview(businessDate);

    if (preview.already_closed) {
      throw new Error(`تم تقفيل يوم ${businessDate} بالفعل`);
    }

    const systemClosingBalance = roundFinancial(
      Number(preview.system_closing_balance || 0),
    );

    const difference = roundFinancial(countedAmount - systemClosingBalance);

    if (Math.abs(difference) > 0.01) {
      throw new Error(
        `يوجد فرق في جرد الدرج. رصيد النظام ${roundFinancial(
          systemClosingBalance,
        )} ج.م والجرد الفعلي ${roundFinancial(
          countedAmount,
        )} ج.م والفرق ${roundFinancial(difference)} ج.م`,
      );
    }

    if (carryOverAmount > countedAmount) {
      throw new Error('المبلغ المتبقي لليوم التالي أكبر من رصيد الدرج');
    }

    const transferAmount = roundFinancial(countedAmount - carryOverAmount);

    const closingResult = db
      .prepare(
        `
        INSERT INTO cash_day_closings (
          business_date,
          opening_drawer_balance,
          day_cash_in,
          day_cash_out,
          system_closing_balance,
          counted_closing_balance,
          difference,
          carry_over_amount,
          transfer_amount,
          target_account,
          closed_by
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        businessDate,
        Number(preview.opening_drawer_balance || 0),
        Number(preview.day_cash_in || 0),
        Number(preview.day_cash_out || 0),
        systemClosingBalance,
        countedAmount,
        difference,
        carryOverAmount,
        transferAmount,
        transferAmount > 0 ? targetAccount : null,
        input.closed_by ?? null,
      );

    const closingId = Number(closingResult.lastInsertRowid);

    if (transferAmount > 0) {
      const note =
        `تقفيل يوم ${businessDate} - ` +
        `تحويل ${roundFinancial(transferAmount)} ج.م - ` +
        `المتبقي في الدرج ${roundFinancial(carryOverAmount)} ج.م`;

      createCashMovement({
        type: 'transfer',
        direction: 'out',
        amount: transferAmount,
        payment_method: 'store_cash',
        reference_id: closingId,
        reference_type: 'day_close',
        notes: note,
        created_by: input.closed_by ?? null,
        business_date: businessDate,
      });

      createCashMovement({
        type: 'transfer',
        direction: 'in',
        amount: transferAmount,
        payment_method: targetAccount,
        reference_id: closingId,
        reference_type: 'day_close',
        notes: note,
        created_by: input.closed_by ?? null,
        business_date: businessDate,
      });
    }

    createCriticalActivityLog({
      user_id: input.closed_by ?? null,
      action: 'cash_day_closed',
      entity: 'cash_day_closings',
      entity_id: closingId,
      details: JSON.stringify({
        business_date: businessDate,
        opening_drawer_balance: preview.opening_drawer_balance,
        day_cash_in: preview.day_cash_in,
        day_cash_out: preview.day_cash_out,
        system_closing_balance: systemClosingBalance,
        counted_closing_balance: countedAmount,
        difference,
        carry_over_amount: carryOverAmount,
        transfer_amount: transferAmount,
        target_account: transferAmount > 0 ? targetAccount : null,
      }),
    });

    return {
      ok: true,
      closing_id: closingId,
      business_date: businessDate,

      opening_drawer_balance: Number(preview.opening_drawer_balance || 0),

      day_cash_in: Number(preview.day_cash_in || 0),

      day_cash_out: Number(preview.day_cash_out || 0),

      system_closing_balance: systemClosingBalance,
      counted_closing_balance: countedAmount,
      difference,
      carry_over_amount: carryOverAmount,
      transfer_amount: transferAmount,

      target_account: transferAmount > 0 ? targetAccount : null,
    };
  });

  return tx();
}

function getCashDayClosingMutationContext(closingId: number) {
  const db = getDb();

  if (!closingId) {
    throw new Error('رقم تقفيل اليوم غير صحيح');
  }

  const closing = db
    .prepare(
      `
      SELECT *

      FROM cash_day_closings

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(closingId) as any;

  if (!closing) {
    throw new Error('تقفيل اليوم غير موجود');
  }

  const latestClosing = db
    .prepare(
      `
      SELECT
        id,
        business_date

      FROM cash_day_closings

      ORDER BY
        business_date DESC,
        id DESC

      LIMIT 1
      `,
    )
    .get() as
    | {
        id: number;
        business_date: string;
      }
    | undefined;

  if (Number(latestClosing?.id || 0) !== closingId) {
    throw new Error(
      'لا يمكن تعديل أو إلغاء هذا التقفيل قبل إلغاء التقفيلات الأحدث',
    );
  }

  const movements = db
    .prepare(
      `
      SELECT *

      FROM cash_movements

      WHERE reference_type = 'day_close'
        AND reference_id = ?
        AND cancelled_at IS NULL

      ORDER BY id ASC
      `,
    )
    .all(closingId) as any[];

  const transferAmount = roundFinancial(Number(closing.transfer_amount || 0));

  if (transferAmount > 0) {
    const outMovement = movements.find(
      (movement) =>
        movement.direction === 'out' &&
        resolveCashAccount(movement.payment_method) === 'store_cash',
    );

    const inMovement = movements.find(
      (movement) => movement.direction === 'in',
    );

    if (!outMovement || !inMovement) {
      throw new Error('حركات تحويل تقفيل اليوم غير مكتملة');
    }

    if (
      Math.abs(Number(outMovement.amount || 0) - transferAmount) > 0.01 ||
      Math.abs(Number(inMovement.amount || 0) - transferAmount) > 0.01
    ) {
      throw new Error('قيمة تحويل تقفيل اليوم غير متطابقة');
    }

    const destinationBalance = getAccountBalance(inMovement.payment_method);

    if (destinationBalance + 0.0001 < transferAmount) {
      throw new Error(
        `لا يمكن تعديل أو إلغاء التقفيل لأن رصيد ${getAccountLabel(
          resolveCashAccount(inMovement.payment_method),
        )} لا يكفي لعكس تحويل التقفيل`,
      );
    }
  } else if (movements.length > 0) {
    throw new Error('بيانات تحويل تقفيل اليوم غير متطابقة');
  }

  return {
    db,
    closing,
    movements,
  };
}

function cancelDayCloseMovements(
  movements: any[],
  actorId: number | null,
  reason: string,
) {
  const db = getDb();

  const cancelMovement = db.prepare(
    `
    UPDATE cash_movements

    SET
      cancelled_at =
        CURRENT_TIMESTAMP,

      cancelled_by = ?,

      cancel_reason = ?

    WHERE id = ?
      AND cancelled_at IS NULL
    `,
  );

  for (const movement of movements) {
    cancelMovement.run(actorId, reason, Number(movement.id));
  }
}

export function cancelCashDayClosing(input: {
  closing_id: number;
  reason?: string | null;
  actor_id?: number | null;
}) {
  const db = getDb();

  const closingId = Number(input.closing_id || 0);

  const reason = String(input.reason || '').trim() || 'إلغاء تقفيل يوم';

  const tx = db.transaction(() => {
    const { closing, movements } = getCashDayClosingMutationContext(closingId);

    const businessDate = String(closing.business_date || '');

    cancelDayCloseMovements(movements, input.actor_id ?? null, reason);

    /*
      نحذف سجل التقفيل النشط حتى يصبح
      اليوم مفتوحًا ويمكن تقفيله مرة أخرى.

      تفاصيل التقفيل القديمة محفوظة
      في Activity Log وحركات التحويل
      القديمة تظل موجودة بحالة ملغاة.
    */
    db.prepare(
      `
      DELETE FROM cash_day_closings

      WHERE id = ?
      `,
    ).run(closingId);

    createCriticalActivityLog({
      user_id: input.actor_id ?? null,

      action: 'cash_day_close_cancelled',

      entity: 'cash_day_closings',

      entity_id: closingId,

      details: JSON.stringify({
        business_date: businessDate,

        opening_drawer_balance: Number(closing.opening_drawer_balance || 0),

        day_cash_in: Number(closing.day_cash_in || 0),

        day_cash_out: Number(closing.day_cash_out || 0),

        system_closing_balance: Number(closing.system_closing_balance || 0),

        counted_closing_balance: Number(closing.counted_closing_balance || 0),

        carry_over_amount: Number(closing.carry_over_amount || 0),

        transfer_amount: Number(closing.transfer_amount || 0),

        target_account: closing.target_account ?? null,

        reason,
      }),
    });

    return {
      success: true,

      closing_id: closingId,

      business_date: businessDate,
    };
  });

  return tx();
}

export function updateCashDayClosing(input: {
  closing_id: number;
  carry_over_amount: number;
  target_account?: string;
  actor_id?: number | null;
}) {
  const db = getDb();

  const closingId = Number(input.closing_id || 0);

  const carryOverAmount = roundFinancial(Number(input.carry_over_amount || 0));

  if (!Number.isFinite(carryOverAmount) || carryOverAmount < 0) {
    throw new Error('المبلغ المتبقي في الدرج غير صحيح');
  }

  const targetAccount = resolveCashAccount(
    input.target_account || 'owner_cash',
  );

  if (!['owner_cash', 'owner_bank', 'owner_vodafone'].includes(targetAccount)) {
    throw new Error('حساب تحويل تقفيل اليوم غير صحيح');
  }

  const tx = db.transaction(() => {
    const { closing, movements } = getCashDayClosingMutationContext(closingId);

    const countedAmount = roundFinancial(
      Number(closing.counted_closing_balance || 0),
    );

    if (carryOverAmount > countedAmount) {
      throw new Error('المبلغ المتبقي لليوم التالي أكبر من رصيد الدرج');
    }

    const newTransferAmount = roundFinancial(countedAmount - carryOverAmount);

    const businessDate = String(closing.business_date || '');

    const oldCarryOver = Number(closing.carry_over_amount || 0);

    const oldTransferAmount = Number(closing.transfer_amount || 0);

    const oldTargetAccount = closing.target_account ?? null;

    cancelDayCloseMovements(
      movements,
      input.actor_id ?? null,
      `تم تعديل تقفيل يوم ${businessDate}`,
    );

    db.prepare(
      `
      UPDATE cash_day_closings

      SET
        carry_over_amount = ?,

        transfer_amount = ?,

        target_account = ?

      WHERE id = ?
      `,
    ).run(
      carryOverAmount,

      newTransferAmount,

      newTransferAmount > 0 ? targetAccount : null,

      closingId,
    );

    if (newTransferAmount > 0) {
      const note =
        `تقفيل يوم ${businessDate} - ` +
        `تحويل ${roundFinancial(newTransferAmount)} ج.م - ` +
        `المتبقي في الدرج ${roundFinancial(carryOverAmount)} ج.م`;

      createCashMovement({
        type: 'transfer',

        direction: 'out',

        amount: newTransferAmount,

        payment_method: 'store_cash',

        reference_id: closingId,

        reference_type: 'day_close',

        notes: note,

        created_by: input.actor_id ?? null,

        business_date: businessDate,
      });

      createCashMovement({
        type: 'transfer',

        direction: 'in',

        amount: newTransferAmount,

        payment_method: targetAccount,

        reference_id: closingId,

        reference_type: 'day_close',

        notes: note,

        created_by: input.actor_id ?? null,

        business_date: businessDate,
      });
    }

    createCriticalActivityLog({
      user_id: input.actor_id ?? null,

      action: 'cash_day_close_updated',

      entity: 'cash_day_closings',

      entity_id: closingId,

      details: JSON.stringify({
        business_date: businessDate,

        before: {
          carry_over_amount: oldCarryOver,

          transfer_amount: oldTransferAmount,

          target_account: oldTargetAccount,
        },

        after: {
          carry_over_amount: carryOverAmount,

          transfer_amount: newTransferAmount,

          target_account: newTransferAmount > 0 ? targetAccount : null,
        },
      }),
    });

    return {
      success: true,

      closing_id: closingId,

      business_date: businessDate,

      counted_closing_balance: countedAmount,

      carry_over_amount: carryOverAmount,

      transfer_amount: newTransferAmount,

      target_account: newTransferAmount > 0 ? targetAccount : null,
    };
  });

  return tx();
}

export function getCashMovementMutationContext(movementIdInput: number) {
  const db = getDb();

  normalizeLegacyCashMovementAccounts();

  const movementId = Number(movementIdInput || 0);

  if (!movementId) {
    throw new Error('رقم حركة الخزنة غير صحيح');
  }

  const movement = db
    .prepare(
      `
      SELECT *
      FROM cash_movements
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(movementId) as any;

  if (!movement) {
    throw new Error('حركة الخزنة غير موجودة');
  }

  if (movement.cancelled_at) {
    throw new Error('حركة الخزنة ملغاة بالفعل');
  }

  if (Number(movement.replacement_movement_id || 0) > 0) {
    throw new Error('تم تعديل أو عكس هذه الحركة بالفعل');
  }

  const isManual =
    movement.reference_type === 'manual' &&
    (movement.type === 'deposit' || movement.type === 'withdraw');

  const isTransfer =
    movement.type === 'transfer' && movement.reference_type === 'cash_transfer';

  if (!isManual && !isTransfer) {
    throw new Error('هذه الحركة مرتبطة بعملية أخرى ويجب تعديلها من مصدرها');
  }

  if (isManual) {
    return {
      kind: 'manual' as const,
      movement,
      accounts: [resolveCashAccount(movement.payment_method)],
    };
  }

  const outId =
    movement.direction === 'in'
      ? Number(movement.reference_id || 0)
      : Number(movement.id);

  const outMovement = db
    .prepare(
      `
      SELECT *
      FROM cash_movements
      WHERE id = ?
        AND type = 'transfer'
        AND direction = 'out'
        AND reference_type = 'cash_transfer'
      LIMIT 1
      `,
    )
    .get(outId) as any;

  const inMovement = db
    .prepare(
      `
      SELECT *
      FROM cash_movements
      WHERE type = 'transfer'
        AND direction = 'in'
        AND reference_type = 'cash_transfer'
        AND reference_id = ?
      ORDER BY id ASC
      LIMIT 1
      `,
    )
    .get(outId) as any;

  if (!outMovement || !inMovement) {
    throw new Error('تعذر العثور على طرفي التحويل');
  }

  if (outMovement.cancelled_at || inMovement.cancelled_at) {
    throw new Error('التحويل ملغي بالفعل');
  }

  if (
    Number(outMovement.replacement_movement_id || 0) > 0 ||
    Number(inMovement.replacement_movement_id || 0) > 0
  ) {
    throw new Error('تم تعديل أو عكس هذا التحويل بالفعل');
  }

  if (
    Math.abs(Number(outMovement.amount || 0) - Number(inMovement.amount || 0)) >
    0.01
  ) {
    throw new Error('قيمة طرفي التحويل غير متطابقة');
  }

  return {
    kind: 'transfer' as const,
    movement,
    outMovement,
    inMovement,
    accounts: Array.from(
      new Set([
        resolveCashAccount(outMovement.payment_method),
        resolveCashAccount(inMovement.payment_method),
      ]),
    ),
  };
}

export function updateCashMovement(input: {
  id: number;

  type?: 'deposit' | 'withdraw';
  approved_by?: number | null;
  amount: number;

  payment_method?: string;

  from_account?: string;
  to_account?: string;
  transfer_fee?: number;

  notes?: string | null;

  actor_id?: number | null;
  business_date?: string | null;
  shift_id?: number | null;
}) {
  const db = getDb();

  normalizeLegacyCashMovementAccounts();

  const movementId = Number(input.id || 0);

  const amount = roundFinancial(Number(input.amount || 0));

  if (!movementId) {
    throw new Error('رقم حركة الخزنة غير صحيح');
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('مبلغ حركة الخزنة غير صحيح');
  }

  const context = getCashMovementMutationContext(movementId);

  const actorId = Number(input.actor_id || 0);

  const correctionShiftId =
    input.shift_id === undefined || input.shift_id === null
      ? null
      : Number(input.shift_id);

  const correctionBusinessDate =
    correctionShiftId !== null && correctionShiftId > 0
      ? getShiftBusinessDate(correctionShiftId)
      : input.business_date
        ? normalizeBusinessDate(input.business_date)
        : getCurrentBusinessDate(db);

  if (context.kind === 'manual') {
    const movement = context.movement;

    const newType =
      input.type === 'withdraw'
        ? 'withdraw'
        : input.type === 'deposit'
          ? 'deposit'
          : movement.type;

    const newDirection: 'in' | 'out' = newType === 'deposit' ? 'in' : 'out';

    const newAccount = resolveCashAccount(
      input.payment_method || movement.payment_method || 'store_cash',
    );

    if (
      newAccount !== resolveCashAccount(movement.payment_method) ||
      (newType === 'deposit' && movement.type !== 'deposit')
    ) {
      assertFinancialAccountOpen(newAccount);
    }

    const notes =
      input.notes === undefined
        ? (movement.notes ?? null)
        : String(input.notes || '').trim() || null;

    const reverseDirection: 'in' | 'out' =
      movement.direction === 'in' ? 'out' : 'in';

    const tx = db.transaction(() => {
      /*
       * لا نعدل أو نلغي الحركة التاريخية.
       * نسجل عكسها في الشفت الحالي.
       */
      const reverse = createCashMovement({
        type: movement.type,

        direction: reverseDirection,

        amount: Number(movement.amount || 0),

        payment_method: movement.payment_method,

        reference_id: Number(movement.id),

        reference_type: 'manual_update_reverse',

        notes: `عكس حركة خزنة قديمة بسبب التعديل #${movement.id}`,

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: correctionShiftId,
      });

      const reverseMovementId = Number(reverse.lastInsertRowid || 0);

      const replacement = createCashMovement({
        type: newType,

        direction: newDirection,

        amount,

        payment_method: newAccount,

        reference_id: null,

        reference_type: 'manual',

        notes: notes || (newType === 'deposit' ? 'إيداع يدوي' : 'سحب يدوي'),

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: correctionShiftId,
      });

      const newMovementId = Number(replacement.lastInsertRowid || 0);

      /*
       * replacement_movement_id هنا لا يعني
       * حذف الحركة القديمة محاسبيًا.
       *
       * هو فقط يمنع تعديلها مرة ثانية
       * بعد تسجيل التصحيح.
       */
      db.prepare(
        `
        UPDATE cash_movements

        SET replacement_movement_id = ?

        WHERE id = ?
        `,
      ).run(newMovementId, movement.id);

      createCriticalActivityLog({
        user_id: actorId,
        approved_by: input.approved_by ?? null,
        action: 'cash_movement_updated',

        entity: 'cash_movements',

        entity_id: movement.id,

        details: JSON.stringify({
          before: {
            id: movement.id,

            type: movement.type,

            direction: movement.direction,

            amount: Number(movement.amount || 0),

            payment_method: movement.payment_method,

            notes: movement.notes,

            shift_id: movement.shift_id ?? null,
          },

          correction: {
            reverse_movement_id: reverseMovementId,

            shift_id: correctionShiftId,
          },

          after: {
            id: newMovementId,

            type: newType,

            direction: newDirection,

            amount,

            payment_method: newAccount,

            notes,

            shift_id: correctionShiftId,
          },
        }),
      });

      return {
        success: true,

        replaced_movement_id: Number(movement.id),

        reverse_movement_id: reverseMovementId,

        movement_id: newMovementId,

        type: newType,

        direction: newDirection,

        amount,

        payment_method: newAccount,

        shift_id: correctionShiftId,
      };
    });

    return tx();
  }

  const { outMovement, inMovement } = context;

  const oldAmount = roundFinancial(Number(outMovement.amount || 0));

  const fromAccount = resolveCashAccount(
    input.from_account || outMovement.payment_method,
  );

  const toAccount = resolveCashAccount(
    input.to_account || inMovement.payment_method,
  );

  if (fromAccount !== resolveCashAccount(outMovement.payment_method)) {
    assertFinancialAccountOpen(fromAccount);
  }

  if (toAccount !== resolveCashAccount(inMovement.payment_method)) {
    assertFinancialAccountOpen(toAccount);
  }

  if (fromAccount === toAccount) {
    throw new Error('لا يمكن التحويل لنفس الحساب');
  }

  const notes =
    input.notes === undefined
      ? (outMovement.notes ?? null)
      : String(input.notes || '').trim() || null;

  const feePlan = planTransferFeeCorrection({
    source: 'transfer',
    sourceId: Number(outMovement.id),
    previousAccount: outMovement.payment_method,
    previousAmount: oldAmount,
    account: fromAccount,
    amount,
    override: input.transfer_fee,
  });

  const tx = db.transaction(() => {
    /*
     * عكس التحويل القديم:
     * الحساب المستلم القديم يخرج منه المبلغ،
     * والحساب المصدر القديم يرجع له المبلغ.
     */
    const reverseOut = createCashMovement({
      type: 'transfer',

      direction: 'out',

      amount: oldAmount,

      payment_method: inMovement.payment_method,

      reference_id: Number(outMovement.id),

      reference_type: 'cash_transfer_update_reverse',

      notes: `عكس تحويل خزنة قديم بسبب التعديل #${outMovement.id}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const reverseOutId = Number(reverseOut.lastInsertRowid || 0);

    const reverseIn = createCashMovement({
      type: 'transfer',

      direction: 'in',

      amount: oldAmount,

      payment_method: outMovement.payment_method,

      reference_id: reverseOutId,

      reference_type: 'cash_transfer_update_reverse',

      notes: `عكس تحويل خزنة قديم بسبب التعديل #${outMovement.id}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const reverseInId = Number(reverseIn.lastInsertRowid || 0);

    /*
     * تسجيل التحويل المصحح كعملية جديدة.
     */
    const newOut = createCashMovement({
      type: 'transfer',

      direction: 'out',

      amount,

      payment_method: fromAccount,

      reference_id: null,

      reference_type: 'cash_transfer',

      notes: notes || `تحويل من ${fromAccount} إلى ${toAccount}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const newOutId = Number(newOut.lastInsertRowid || 0);

    const newIn = createCashMovement({
      type: 'transfer',

      direction: 'in',

      amount,

      payment_method: toAccount,

      reference_id: newOutId,

      reference_type: 'cash_transfer',

      notes: notes || `تحويل من ${fromAccount} إلى ${toAccount}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const newInId = Number(newIn.lastInsertRowid || 0);

    db.prepare(
      `
      UPDATE cash_movements

      SET
        replacement_movement_id =
          CASE
            WHEN id = ?
              THEN ?
            WHEN id = ?
              THEN ?
            ELSE
              replacement_movement_id
          END

      WHERE id IN (?, ?)
      `,
    ).run(
      outMovement.id,
      newOutId,

      inMovement.id,
      newInId,

      outMovement.id,
      inMovement.id,
    );

    applyTransferFeeCorrection(feePlan, {
      newSourceId: newOutId,
      actorId,
      approvedBy: input.approved_by,
      businessDate: correctionBusinessDate,
      shiftId: correctionShiftId,
    });

    createCriticalActivityLog({
      user_id: actorId,

      approved_by: input.approved_by ?? null,

      action: 'cash_transfer_updated',

      entity: 'cash_movements',

      entity_id: outMovement.id,

      details: JSON.stringify({
        before: {
          out_id: outMovement.id,

          in_id: inMovement.id,

          amount: oldAmount,

          transfer_fee: feePlan.previousAmount,

          from_account: outMovement.payment_method,

          to_account: inMovement.payment_method,

          shift_id: outMovement.shift_id ?? null,
        },

        correction: {
          reverse_out_id: reverseOutId,

          reverse_in_id: reverseInId,

          shift_id: correctionShiftId,
        },

        after: {
          out_id: newOutId,

          in_id: newInId,

          amount,

          transfer_fee: feePlan.fee,

          from_account: fromAccount,

          to_account: toAccount,

          shift_id: correctionShiftId,
        },
      }),
    });

    return {
      success: true,

      replaced_movement_ids: [Number(outMovement.id), Number(inMovement.id)],

      reverse_movement_ids: [reverseOutId, reverseInId],

      movement_ids: [newOutId, newInId],

      amount,

      transfer_fee: feePlan.fee,

      from_account: fromAccount,

      to_account: toAccount,

      shift_id: correctionShiftId,
    };
  });

  return tx();
}

export function cancelCashMovement(input: {
  id: number;
  reason?: string | null;
  refund_transfer_fee?: boolean;
  approved_by?: number | null;
  actor_id?: number | null;
  business_date?: string | null;
  shift_id?: number | null;
}) {
  const db = getDb();

  normalizeLegacyCashMovementAccounts();

  const movementId = Number(input.id || 0);

  if (!movementId) {
    throw new Error('رقم حركة الخزنة غير صحيح');
  }

  const context = getCashMovementMutationContext(movementId);

  const actorId = Number(input.actor_id || 0);

  const correctionShiftId =
    input.shift_id === undefined || input.shift_id === null
      ? null
      : Number(input.shift_id);

  const correctionBusinessDate =
    correctionShiftId !== null && correctionShiftId > 0
      ? getShiftBusinessDate(correctionShiftId)
      : input.business_date
        ? normalizeBusinessDate(input.business_date)
        : getCurrentBusinessDate(db);

  const reason = String(input.reason || '').trim() || 'إلغاء حركة خزنة';

  if (context.kind === 'manual') {
    const movement = context.movement;

    const reverseDirection: 'in' | 'out' =
      movement.direction === 'in' ? 'out' : 'in';

    const tx = db.transaction(() => {
      const reverse = createCashMovement({
        type: movement.type,

        direction: reverseDirection,

        amount: Number(movement.amount || 0),

        payment_method: movement.payment_method,

        reference_id: Number(movement.id),

        reference_type: 'manual_cancel_reverse',

        notes: `عكس حركة خزنة ملغاة #${movement.id}`,

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: correctionShiftId,
      });

      const reverseMovementId = Number(reverse.lastInsertRowid || 0);

      db.prepare(
        `
        UPDATE cash_movements

        SET replacement_movement_id = ?

        WHERE id = ?
        `,
      ).run(reverseMovementId, movement.id);

      createCriticalActivityLog({
        user_id: actorId,
        approved_by: input.approved_by ?? null,
        action: 'cash_movement_cancelled',

        entity: 'cash_movements',

        entity_id: movement.id,

        details: JSON.stringify({
          type: movement.type,

          direction: movement.direction,

          amount: movement.amount,

          payment_method: movement.payment_method,

          reason,

          reverse_movement_id: reverseMovementId,

          shift_id: correctionShiftId,
        }),
      });

      return {
        success: true,

        cancelled_ids: [movement.id],

        reverse_movement_id: reverseMovementId,

        shift_id: correctionShiftId,
      };
    });

    return tx();
  }

  const { outMovement, inMovement } = context;

  const oldAmount = roundFinancial(Number(outMovement.amount || 0));

  const tx = db.transaction(() => {
    /*
     * عكس التحويل بدل حذف
     * أو إلغاء التاريخ القديم.
     */
    const reverseOut = createCashMovement({
      type: 'transfer',

      direction: 'out',

      amount: oldAmount,

      payment_method: inMovement.payment_method,

      reference_id: Number(outMovement.id),

      reference_type: 'cash_transfer_cancel_reverse',

      notes: `عكس تحويل خزنة ملغى #${outMovement.id}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const reverseOutId = Number(reverseOut.lastInsertRowid || 0);

    const reverseIn = createCashMovement({
      type: 'transfer',

      direction: 'in',

      amount: oldAmount,

      payment_method: outMovement.payment_method,

      reference_id: reverseOutId,

      reference_type: 'cash_transfer_cancel_reverse',

      notes: `عكس تحويل خزنة ملغى #${outMovement.id}`,

      created_by: actorId,

      business_date: correctionBusinessDate,

      shift_id: correctionShiftId,
    });

    const reverseInId = Number(reverseIn.lastInsertRowid || 0);

    /*
     * نستخدم replacement_movement_id
     * كعلامة إن العملية القديمة
     * تم عكسها بالفعل.
     */
    db.prepare(
      `
      UPDATE cash_movements

      SET
        replacement_movement_id =
          CASE
            WHEN id = ?
              THEN ?
            WHEN id = ?
              THEN ?
            ELSE
              replacement_movement_id
          END

      WHERE id IN (?, ?)
      `,
    ).run(
      outMovement.id,
      reverseInId,

      inMovement.id,
      reverseOutId,

      outMovement.id,
      inMovement.id,
    );

    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundLinkedTransferFee({
        fee_expense_id: outMovement.transfer_fee_expense_id,
        actor_id: actorId,
        can_manage_all: true,
        approved_by: input.approved_by,
        reason,
      });

    createCriticalActivityLog({
      user_id: actorId,

      approved_by: input.approved_by ?? null,

      action: 'cash_transfer_cancelled',

      entity: 'cash_movements',

      entity_id: outMovement.id,

      details: JSON.stringify({
        out_id: outMovement.id,

        in_id: inMovement.id,

        amount: oldAmount,

        from_account: outMovement.payment_method,

        to_account: inMovement.payment_method,

        reason,

        transfer_fee_refunded: transferFeeRefunded,

        reverse_out_id: reverseOutId,

        reverse_in_id: reverseInId,

        shift_id: correctionShiftId,
      }),
    });

    return {
      success: true,

      cancelled_ids: [outMovement.id, inMovement.id],

      transfer_fee_refunded: transferFeeRefunded,

      reverse_movement_ids: [reverseOutId, reverseInId],

      shift_id: correctionShiftId,
    };
  });

  return tx();
}
