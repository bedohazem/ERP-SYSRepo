import { assertPaymentMethodChange } from './payment-method-settings.repo';
import { getDb } from '../db';
import {
  findTransferFeeSource,
  resolveOutgoingTransferFee,
} from './supplier-transfer-fees.repo';

// ERP_EXPENSE_TRANSFER_FEE_V24A2
import type { OperationDateFilter } from '../operation-date-sql';
import { createCashMovement, resolveCashAccount } from './cash.repo';
import { createCriticalActivityLog } from './activity.repo';
import {
  getAttributableOpenCashShift,
  getOpenCashShift,
  resolveFinancialOperationShift,
} from './cash-shifts.repo';
import { roundFinancial } from '../../../shared/money';
import { resolveFinancialBusinessDate } from '../financial-business-date';

const REAL_EXPENSE_UPDATE_SQL = `
  al.action = 'expense_updated'
  AND al.entity = 'expenses'
  AND al.entity_id = e.id
  AND CASE
    WHEN json_valid(al.details) THEN (
      COALESCE(
        json_extract(al.details, '$.before.title'), ''
      ) <> COALESCE(
        json_extract(al.details, '$.after.title'), ''
      )
      OR COALESCE(
        json_extract(al.details, '$.before.category'), ''
      ) <> COALESCE(
        json_extract(al.details, '$.after.category'), ''
      )
      OR COALESCE(
        CAST(json_extract(al.details, '$.before.amount') AS REAL), 0
      ) <> COALESCE(
        CAST(json_extract(al.details, '$.after.amount') AS REAL), 0
      )
      OR COALESCE(
        json_extract(al.details, '$.before.payment_method'), ''
      ) <> COALESCE(
        json_extract(al.details, '$.after.payment_method'), ''
      )
      OR COALESCE(
        CAST(json_extract(al.details, '$.before.transfer_fee') AS REAL), 0
      ) <> COALESCE(
        CAST(json_extract(al.details, '$.after.transfer_fee') AS REAL), 0
      )
      OR COALESCE(
        json_extract(al.details, '$.before.notes'), ''
      ) <> COALESCE(
        json_extract(al.details, '$.after.notes'), ''
      )
    )
    ELSE 0
  END
`;

export type CreateExpenseInput = {
  transfer_fee?: number;
  title: string;
  category?: string | null;
  amount: number;
  payment_method?: string;
  notes?: string | null;
  created_by?: number | null;
};

export type CancelExpenseInput = {
  id: number;
  reason?: string | null;
  // افتراضيًا الرسوم لا تُسترد: التحويل الذي تم لا ترجع رسومه.
  refund_transfer_fee?: boolean;
  actor_id?: number | null;
  can_manage_all?: boolean;
  approved_by?: number | null;
};

export type UpdateExpenseInput = {
  transfer_fee?: number;
  id: number;
  title: string;
  category?: string | null;
  amount: number;
  payment_method?: string;
  notes?: string | null;
  actor_id?: number | null;
  can_manage_all?: boolean;
  approved_by?: number | null;
};

function appendCreatedByFilter(
  where: string[],
  params: any[],
  createdBy?: number | null,
) {
  if (createdBy === undefined || createdBy === null) {
    return;
  }

  const userId = Number(createdBy);

  if (!Number.isFinite(userId) || userId <= 0) {
    where.push('1 = 0');
    return;
  }

  where.push('e.created_by = ?');
  params.push(userId);
}

function isExpenseAdmin(actorId: number) {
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

export type CreateExpenseResult = {
  id: number;
  success: boolean;
  shift_id: number | null;
  transfer_fee: number;
  transfer_fee_expense_id: number | null;
  cash_total: number;
};

export function createExpense(input: CreateExpenseInput): CreateExpenseResult {
  const db = getDb();

  const title = input.title?.trim();

  if (!title) {
    throw new Error('عنوان المصروف مطلوب');
  }

  const amount = roundFinancial(input.amount);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('قيمة المصروف غير صحيحة');
  }

  const actorId = Number(input.created_by || 0);

  const paymentMethod = resolveCashAccount(input.payment_method || 'cash');

  const transferFee =
    input.transfer_fee === undefined
      ? 0
      : resolveOutgoingTransferFee(paymentMethod, amount, input.transfer_fee);

  const financialShift = resolveFinancialOperationShift(
    actorId,
    [paymentMethod],
    'لا يمكن تسجيل مصروف من درج المحل بدون شفت مفتوح',
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

  const tx = db.transaction(() => {
    const result = db
      .prepare(
        `
        INSERT INTO expenses (
          title,
          category,
          amount,
          payment_method,
          notes,
          created_by,
          business_date,
          shift_id
        )

        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        title,
        input.category?.trim() || null,
        amount,
        paymentMethod,
        input.notes?.trim() || null,
        actorId,
        businessDate,
        openShift?.id ?? null,
      );

    const expenseId = Number(result.lastInsertRowid);

    createCriticalActivityLog({
      user_id: actorId,

      action: 'expense_created',

      entity: 'expenses',

      entity_id: expenseId,

      details: JSON.stringify({
        title,

        category: input.category?.trim() || null,

        amount,

        payment_method: paymentMethod,

        notes: input.notes?.trim() || null,

        shift_id: openShift?.id ?? null,
        business_date: businessDate,
      }),
    });

    createCashMovement({
      type: 'expense',

      direction: 'out',

      amount,

      payment_method: paymentMethod,

      reference_id: expenseId,

      reference_type: 'expense',

      notes: `مصروف: ${title}`,

      created_by: actorId,

      business_date: businessDate,

      shift_id: openShift?.id ?? null,
    });

    let transferFeeExpenseId: number | null = null;

    if (transferFee > 0) {
      const feeExpense = createExpense({
        title: 'رسوم تحويل مصروف #' + expenseId,
        category:
          '\u0631\u0633\u0648\u0645 \u0627\u0644\u062a\u062d\u0648\u064a\u0644',
        amount: transferFee,
        payment_method: paymentMethod,
        created_by: actorId,
        transfer_fee: 0,
      });

      transferFeeExpenseId = feeExpense.id;

      db.prepare(
        'UPDATE expenses SET transfer_fee_expense_id = ? WHERE id = ?',
      ).run(transferFeeExpenseId, expenseId);
    }

    return {
      id: expenseId,
      success: true,
      shift_id: openShift?.id ?? null,
      transfer_fee: transferFee,
      transfer_fee_expense_id: transferFeeExpenseId,
      cash_total: roundFinancial(amount + transferFee),
    };
  });

  return tx();
}

const expenseAccountingDateSql =
  "COALESCE(NULLIF(e.business_date, ''), erp_business_date(e.created_at))";

function appendExpenseTimeFilters(
  where: string[],
  params: Array<string | number>,
  input?: OperationDateFilter,
) {
  const basis = input?.date_basis ?? 'business';

  if (basis !== 'created' && basis !== 'business') {
    throw new Error('Invalid expense date basis');
  }

  const dateSql =
    basis === 'created'
      ? 'erp_business_date(e.created_at)'
      : expenseAccountingDateSql;

  if (input?.date_from) {
    where.push(dateSql + ' >= ?');
    params.push(input.date_from);
  }

  if (input?.date_to) {
    where.push(dateSql + ' <= ?');
    params.push(input.date_to);
  }

  if (input?.shift_id != null) {
    const shiftId = input.shift_id;

    if (!Number.isSafeInteger(shiftId) || shiftId < 0) {
      throw new Error('Invalid expense shift filter');
    }

    if (shiftId === 0) {
      where.push('IFNULL(e.shift_id, 0) = 0');
    } else {
      where.push('e.shift_id = ?');
      params.push(shiftId);
    }
  }
}

export function listExpenses(input?: {
  date_from?: string;
  date_to?: string;
  date_basis?: 'created' | 'business';
  shift_id?: number | null;
  search?: string;
  created_by?: number | null;
}) {
  const db = getDb();

  const where: string[] = [`e.cancelled_at IS NULL`];
  const params: any[] = [];

  appendExpenseTimeFilters(where, params, input);

  if (input?.search?.trim()) {
    const searchText = input.search.trim();

    const parsedId = /^#?\d+$/.test(searchText)
      ? Number(searchText.replace(/^#/, ''))
      : 0;

    const expenseId =
      Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : 0;

    where.push(`
      (
        e.id = ?
        OR e.title LIKE ?
        OR IFNULL(e.category, '') LIKE ?
        OR IFNULL(e.notes, '') LIKE ?
      )
    `);

    const search = `%${searchText}%`;

    params.push(expenseId, search, search, search);
  }

  appendCreatedByFilter(where, params, input?.created_by);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  return db
    .prepare(
      `
      SELECT
        e.*,
        ${expenseAccountingDateSql} AS accounting_date,
        u.name AS created_by_name
      FROM expenses e
      LEFT JOIN users u ON u.id = e.created_by

      ${whereSql}

      ORDER BY e.id DESC
    `,
    )
    .all(...params);
}

export function listExpensesPage(input?: {
  date_from?: string;
  date_to?: string;
  date_basis?: 'created' | 'business';
  shift_id?: number | null;
  search?: string;
  created_by?: number | null;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);
  const offset = Math.max(Number(input?.offset || 0), 0);

  const where: string[] = [];
  const params: any[] = [];

  appendExpenseTimeFilters(where, params, input);

  if (input?.search?.trim()) {
    const searchText = input.search.trim();

    const parsedId = /^#?\d+$/.test(searchText)
      ? Number(searchText.replace(/^#/, ''))
      : 0;

    const expenseId =
      Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : 0;

    where.push(`
      (
        e.id = ?
        OR e.title LIKE ?
        OR IFNULL(e.category, '') LIKE ?
        OR IFNULL(e.notes, '') LIKE ?
      )
    `);

    const search = `%${searchText}%`;

    params.push(expenseId, search, search, search);
  }

  appendCreatedByFilter(where, params, input?.created_by);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        e.*,
        ${expenseAccountingDateSql} AS accounting_date,

        (
          SELECT COUNT(*)
          FROM activity_logs al
          WHERE ${REAL_EXPENSE_UPDATE_SQL}
        ) AS update_count,

        (
          SELECT f.amount
          FROM expenses f
          WHERE f.id = e.transfer_fee_expense_id
            AND f.cancelled_at IS NULL
        ) AS transfer_fee,

        u.name AS created_by_name

      FROM expenses e

      LEFT JOIN users u
        ON u.id = e.created_by

      ${whereSql}

      ORDER BY e.id DESC

      LIMIT ?
      OFFSET ?
    `,
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  const totalRow = db
    .prepare(
      `
    SELECT COUNT(*) AS total
    FROM expenses e
    ${whereSql}
    `,
    )
    .get(...params) as any;

  const activeWhereSql = where.length
    ? `${whereSql} AND e.cancelled_at IS NULL`
    : `WHERE e.cancelled_at IS NULL`;

  const summary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS total,
        IFNULL(SUM(e.amount), 0) AS total_amount

      FROM expenses e

      ${activeWhereSql}
    `,
    )
    .get(...params) as any;

  return {
    rows: rows.map((row) => ({
      ...row,
      fee_source: findTransferFeeSource(Number(row.id)),
    })),
    total: Number(totalRow?.total || 0),
    total_amount: roundFinancial(summary?.total_amount),
    limit,
    offset,
  };
}

export function getExpenseUpdateHistory(
  expenseId: number,
  requesterId: number,
  isAdmin: boolean,
) {
  const db = getDb();

  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    throw new Error('رقم المصروف غير صحيح');
  }

  const expense = db
    .prepare(
      `
      SELECT id, created_by
      FROM expenses
      WHERE id = ?
      LIMIT 1
    `,
    )
    .get(expenseId) as { id: number; created_by: number | null } | undefined;

  if (!expense) {
    throw new Error('المصروف غير موجود');
  }

  if (!isAdmin && Number(expense.created_by) !== requesterId) {
    throw new Error('غير مصرح لك بعرض سجل هذا المصروف');
  }

  const rows = db
    .prepare(
      `
      SELECT
        al.id,
        al.created_at,
        al.details,
        u.name AS user_name,
        approver.name AS approved_by_name

      FROM activity_logs al

      JOIN expenses e
        ON e.id = al.entity_id

      LEFT JOIN users u
        ON u.id = al.user_id

      LEFT JOIN users approver
        ON approver.id = al.approved_by

      WHERE e.id = ?
        AND ${REAL_EXPENSE_UPDATE_SQL}

      ORDER BY al.id DESC
    `,
    )
    .all(expenseId) as Array<{
    id: number;
    created_at: string;
    details: string;
    user_name: string | null;
    approved_by_name: string | null;
  }>;

  return rows.map((row) => {
    const details = JSON.parse(row.details) as {
      before?: Record<string, unknown>;
      after?: Record<string, unknown>;
    };

    return {
      id: row.id,
      created_at: row.created_at,
      user_name: row.user_name,
      approved_by_name: row.approved_by_name,
      before: details.before ?? {},
      after: details.after ?? {},
    };
  });
}

export function updateExpense(input: UpdateExpenseInput) {
  const db = getDb();

  const expenseId = Number(input.id || 0);

  if (!expenseId) {
    throw new Error('رقم المصروف غير صحيح');
  }

  const title = String(input.title || '').trim();

  if (!title) {
    throw new Error('عنوان المصروف مطلوب');
  }

  const amount = roundFinancial(input.amount);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('قيمة المصروف غير صحيحة');
  }

  const expense = db
    .prepare(
      `
      SELECT *

      FROM expenses

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(expenseId) as any;

  if (!expense) {
    throw new Error('المصروف غير موجود');
  }

  const actorId = Number(input.actor_id || 0);

  const isAdmin = isExpenseAdmin(actorId);

  if (
    input.can_manage_all !== true &&
    !isAdmin &&
    (!actorId || Number(expense.created_by || 0) !== actorId)
  ) {
    throw new Error('غير مصرح لك بتعديل هذا المصروف');
  }

  const feeSource = findTransferFeeSource(expenseId);

  assertFeeNotManagedBySource(feeSource);

  if (expense.cancelled_at) {
    throw new Error('لا يمكن تعديل مصروف ملغي');
  }

  /*
   * الكاشير:
   * تعديل المصروف مسموح فقط داخل
   * نفس الشفت الذي أُنشئ فيه المصروف.
   *
   * الأدمن:
   * can_manage_all = true
   * وبالتالي يقدر يعدل مصروف قديم.
   * التعديل نفسه يُنسب للشفت الحالي إن وجد،
   * أو يتم خارج الشفت لو لا يمس درج المحل.
   */
  if (!isAdmin) {
    const expenseShiftId = Number(expense.shift_id || 0);

    const currentShift = getOpenCashShift();

    if (
      expenseShiftId <= 0 ||
      !currentShift ||
      Number(currentShift.id) !== expenseShiftId
    ) {
      throw new Error(
        'لا يمكن تعديل المصروف إلا داخل نفس الشفت الذي تم تسجيله فيه',
      );
    }
  }

  const cashMovement = db
    .prepare(
      `
      SELECT cm.*

      FROM cash_movements cm

      WHERE cm.type =
        'expense'

        AND cm.direction =
          'out'

        AND cm.reference_type =
          'expense'

        AND cm.reference_id = ?

      ORDER BY cm.id DESC

      LIMIT 1
      `,
    )
    .get(expenseId) as any;

  if (!cashMovement) {
    throw new Error('حركة الخزنة الخاصة بالمصروف غير موجودة');
  }

  if (cashMovement.cancelled_at) {
    throw new Error('حركة الخزنة الخاصة بالمصروف ملغاة بالفعل');
  }

  if (
    Math.abs(Number(cashMovement.amount || 0) - Number(expense.amount || 0)) >
    0.01
  ) {
    throw new Error('قيمة المصروف لا تطابق حركة الخزنة');
  }

  if (
    resolveCashAccount(cashMovement.payment_method) !==
    resolveCashAccount(expense.payment_method)
  ) {
    throw new Error('حساب المصروف لا يطابق حركة الخزنة');
  }

  const category = String(input.category || '').trim() || null;

  const notes = String(input.notes || '').trim() || null;

  const paymentMethod = resolveCashAccount(
    input.payment_method || expense.payment_method || 'store_cash',
  );

  const previousFeeId = Number(expense.transfer_fee_expense_id || 0);

  const previousFee = previousFeeId
    ? (db
        .prepare(
          'SELECT id, amount, payment_method, cancelled_at FROM expenses WHERE id = ?',
        )
        .get(previousFeeId) as
        | {
            id: number;
            amount: number;
            payment_method: string;
            cancelled_at: string | null;
          }
        | undefined)
    : undefined;

  if (previousFeeId && (!previousFee || previousFee.cancelled_at)) {
    throw new Error('رسوم التحويل المرتبطة بالمصروف غير سليمة');
  }

  const oldFeeAmount = Number(previousFee?.amount || 0);

  const accountChanged =
    paymentMethod !==
    resolveCashAccount(expense.payment_method || 'store_cash');
  const amountChanged = amount !== roundFinancial(Number(expense.amount || 0));

  assertPaymentMethodChange(paymentMethod, [
    resolveCashAccount(expense.payment_method || 'store_cash'),
  ]);

  if (feeSource) {
    if (
      accountChanged ||
      title !== String(expense.title || '').trim() ||
      category !== (String(expense.category || '').trim() || null)
    ) {
      throw new Error(
        'رسوم التحويل مرتبطة بعملية أصلية؛ المسموح تصحيح المبلغ أو الملاحظات أو الإلغاء فقط',
      );
    }

    if (Number(input.transfer_fee || 0) > 0) {
      throw new Error('لا يمكن إضافة رسوم تحويل على مصروف رسوم');
    }
  }

  /*
   * لو الواجهة لم ترسل الرسوم وتغير المبلغ أو الحساب،
   * نعيد حسابها بدل ترك رسوم حساب أو مبلغ قديم.
   */
  const nextFeeAmount =
    input.transfer_fee === undefined &&
    (feeSource || !(accountChanged || amountChanged))
      ? oldFeeAmount
      : input.transfer_fee === undefined && !previousFeeId
        ? 0
        : resolveOutgoingTransferFee(paymentMethod, amount, input.transfer_fee);

  const feeChanged =
    oldFeeAmount !== nextFeeAmount ||
    (oldFeeAmount > 0 &&
      resolveCashAccount(expense.payment_method) !== paymentMethod);

  const hasActualChanges =
    feeChanged ||
    title !== String(expense.title || '').trim() ||
    category !== (String(expense.category || '').trim() || null) ||
    amount !== roundFinancial(Number(expense.amount || 0)) ||
    paymentMethod !==
      resolveCashAccount(expense.payment_method || 'store_cash') ||
    notes !== (String(expense.notes || '').trim() || null);

  if (!hasActualChanges) {
    throw new Error('لم يتم تغيير أي بيانات في المصروف');
  }

  const hasFinancialChanges =
    feeChanged ||
    amount !== roundFinancial(Number(expense.amount || 0)) ||
    paymentMethod !==
      resolveCashAccount(expense.payment_method || 'store_cash');

  const financialShift = hasFinancialChanges
    ? resolveFinancialOperationShift(
        actorId,
        [cashMovement.payment_method, paymentMethod],
        'لا يمكن تعديل مصروف يؤثر على درج المحل بدون شفت مفتوح',
      )
    : null;
  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const correctionBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const tx = db.transaction(() => {
    db.prepare(
      `
      UPDATE expenses

      SET
        title = ?,
        category = ?,
        amount = ?,
        payment_method = ?,
        notes = ?,
        updated_shift_id = ?

      WHERE id = ?
      `,
    ).run(
      title,
      category,
      amount,
      paymentMethod,
      notes,
      openShift?.id ?? null,
      expenseId,
    );

    if (feeChanged) {
      if (previousFeeId) {
        cancelExpenseInternal(
          {
            id: previousFeeId,
            actor_id: actorId,
            can_manage_all: input.can_manage_all,
            approved_by: input.approved_by,
            reason: 'تصحيح رسوم التحويل',
          },
          true,
        );
      }

      let nextFeeId: number | null = null;

      if (nextFeeAmount > 0) {
        const fee = createExpense({
          title:
            '\u0631\u0633\u0648\u0645 \u062a\u062d\u0648\u064a\u0644 \u0645\u0635\u0631\u0648\u0641 #' +
            expenseId,
          category:
            '\u0631\u0633\u0648\u0645 \u0627\u0644\u062a\u062d\u0648\u064a\u0644',
          amount: nextFeeAmount,
          payment_method: paymentMethod,
          created_by: actorId,
          transfer_fee: 0,
        });

        nextFeeId = fee.id;
      }

      db.prepare(
        'UPDATE expenses SET transfer_fee_expense_id = ? WHERE id = ?',
      ).run(nextFeeId, expenseId);
    }

    let reverseCashMovementId: number | null = null;
    let newCashMovementId = Number(cashMovement.id);

    if (hasFinancialChanges) {
      /*
       * لا نلغي حركة المصروف القديمة.
       * نعكسها في الشفت الحالي.
       */
      const reverse = createCashMovement({
        type: 'expense',

        direction: 'in',

        amount: Number(cashMovement.amount || 0),

        payment_method: cashMovement.payment_method,

        reference_id: expenseId,

        reference_type: 'expense_update_reverse',

        notes: `عكس المصروف القديم بسبب التعديل #${expenseId}`,

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: openShift?.id ?? null,
      });

      reverseCashMovementId = Number(reverse.lastInsertRowid || 0);

      /*
       * نسجل القيمة الجديدة
       * كحركة مالية جديدة.
       */
      const replacement = createCashMovement({
        type: 'expense',

        direction: 'out',

        amount,

        payment_method: paymentMethod,

        reference_id: expenseId,

        reference_type: 'expense',

        notes: `مصروف: ${title}`,

        created_by: actorId,

        business_date: correctionBusinessDate,

        shift_id: openShift?.id ?? null,
      });

      newCashMovementId = Number(replacement.lastInsertRowid || 0);

      /*
       * نعلّم حركة المصروف القديمة
       * بأنها تم استبدالها بحركة جديدة،
       * مع الاحتفاظ بها في التاريخ المحاسبي.
       */
      db.prepare(
        `
      UPDATE cash_movements
      SET replacement_movement_id = ?
      WHERE id = ?
      `,
      ).run(newCashMovementId, cashMovement.id);
    }

    createCriticalActivityLog({
      user_id: actorId,
      approved_by: input.approved_by ?? null,
      action: 'expense_updated',

      entity: 'expenses',

      entity_id: expenseId,

      details: JSON.stringify({
        before: {
          title: expense.title,

          category: expense.category,

          transfer_fee: oldFeeAmount,
          amount: Number(expense.amount || 0),

          payment_method: expense.payment_method,

          notes: expense.notes,

          cash_movement_id: Number(cashMovement.id),
        },

        after: {
          title,

          category,

          amount,

          payment_method: paymentMethod,

          notes,

          transfer_fee: nextFeeAmount,
          cash_movement_id: newCashMovementId,

          reverse_cash_movement_id: reverseCashMovementId,

          shift_id: openShift?.id ?? null,
        },
      }),
    });

    return {
      success: true,

      id: expenseId,

      old_cash_movement_id: Number(cashMovement.id),

      reverse_cash_movement_id: reverseCashMovementId,

      cash_movement_id: newCashMovementId,

      updated_shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

function assertFeeNotManagedBySource(
  source: ReturnType<typeof findTransferFeeSource>,
) {
  // رسوم المورد ورد فلوس العميل يمكن تصحيح مبلغها من المصروف نفسه.
  if (!source?.active || ['supplier', 'refund'].includes(source.kind)) return;

  throw new Error(
    source.kind === 'expense'
      ? `رسوم التحويل تابعة للمصروف #${source.id}؛ عدّلها أو ألغها من المصروف نفسه`
      : source.kind === 'liability'
        ? `رسوم التحويل تابعة لدفعة الالتزام #${source.id}؛ عدّلها أو ألغها من كشف الالتزام`
        : `رسوم التحويل تابعة لنقل بين الحسابات #${source.id}؛ عدّلها أو ألغها من صفحة الخزنة`,
  );
}

export function cancelExpense(input: CancelExpenseInput) {
  return cancelExpenseInternal(input, false);
}

/*
 * يعكس رسوم عملية تم إلغاؤها عندما يؤكد المستخدم
 * أن الرسوم رجعت أو لم تُخصم أصلًا.
 */
export function refundLinkedTransferFee(input: {
  fee_expense_id: number | null | undefined;
  actor_id: number;
  can_manage_all?: boolean;
  approved_by?: number | null;
  reason?: string | null;
}): boolean {
  const feeId = Number(input.fee_expense_id || 0);
  if (!feeId) return false;

  const fee = getDb()
    .prepare('SELECT cancelled_at FROM expenses WHERE id = ?')
    .get(feeId) as { cancelled_at: string | null } | undefined;
  if (!fee || fee.cancelled_at) return false;

  cancelExpenseInternal(
    {
      id: feeId,
      actor_id: input.actor_id,
      can_manage_all: input.can_manage_all,
      approved_by: input.approved_by,
      reason: input.reason,
    },
    true,
  );

  return true;
}

// ERP_EXPENSE_FEE_LIFECYCLE_V24A3
function cancelExpenseInternal(input: CancelExpenseInput, linkedFee: boolean) {
  const db = getDb();

  const expenseId = Number(input.id);

  if (!expenseId) {
    throw new Error('رقم المصروف غير صحيح');
  }

  const expense = db
    .prepare(
      `
      SELECT *

      FROM expenses

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(expenseId) as any;

  if (!expense) {
    throw new Error('المصروف غير موجود');
  }

  const actorId = Number(input.actor_id || 0);

  const isAdmin = isExpenseAdmin(actorId);

  if (
    input.can_manage_all !== true &&
    !isAdmin &&
    (!actorId || Number(expense.created_by || 0) !== actorId)
  ) {
    throw new Error('غير مصرح لك بإلغاء هذا المصروف');
  }

  if (!linkedFee) {
    assertFeeNotManagedBySource(findTransferFeeSource(expenseId));
  }

  if (expense.cancelled_at) {
    throw new Error('المصروف ملغي بالفعل');
  }

  /*
   * الكاشير:
   * إلغاء المصروف مسموح فقط داخل
   * نفس الشفت الذي أُنشئ فيه المصروف.
   *
   * الأدمن:
   * له Override ويقدر يلغي مصروف قديم.
   * الإلغاء يُنسب للشفت الحالي إن وجد،
   * أو يتم خارج الشفت لو الحساب لا يمس الدرج.
   */
  if (!isAdmin) {
    const expenseShiftId = Number(expense.shift_id || 0);

    const currentShift = getOpenCashShift();

    if (
      expenseShiftId <= 0 ||
      !currentShift ||
      Number(currentShift.id) !== expenseShiftId
    ) {
      throw new Error(
        'لا يمكن إلغاء المصروف إلا داخل نفس الشفت الذي تم تسجيله فيه',
      );
    }
  }

  const cashMovement = db
    .prepare(
      `
      SELECT cm.*

      FROM cash_movements cm

      WHERE cm.type =
        'expense'

        AND cm.direction =
          'out'

        AND cm.reference_type =
          'expense'

        AND cm.reference_id = ?

      ORDER BY cm.id DESC

      LIMIT 1
      `,
    )
    .get(expenseId) as any;

  if (!cashMovement) {
    throw new Error('حركة الخزنة الخاصة بالمصروف غير موجودة');
  }

  if (cashMovement.cancelled_at) {
    throw new Error('حركة الخزنة الخاصة بالمصروف ملغاة بالفعل');
  }

  const financialShift = resolveFinancialOperationShift(
    actorId,
    [cashMovement.payment_method],
    'لا يمكن إلغاء مصروف يؤثر على درج المحل بدون شفت مفتوح',
  );

  const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

  const cancellationBusinessDate = resolveFinancialBusinessDate(
    openShift?.id ?? null,
  );

  const reason = String(input.reason || '').trim() || 'إلغاء مصروف';

  const tx = db.transaction(() => {
    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundLinkedTransferFee({
        fee_expense_id: expense.transfer_fee_expense_id,
        actor_id: actorId,
        can_manage_all: input.can_manage_all,
        approved_by: input.approved_by,
        reason,
      });

    db.prepare(
      `
      UPDATE expenses

      SET
        cancelled_at =
          CURRENT_TIMESTAMP,

        cancelled_by = ?,

        cancelled_shift_id = ?,

        cancel_reason = ?

      WHERE id = ?
      `,
    ).run(actorId, openShift?.id ?? null, reason, expenseId);

    const reverse = createCashMovement({
      type: 'expense',

      direction: 'in',

      amount: Number(cashMovement.amount || 0),

      payment_method: cashMovement.payment_method,

      reference_id: expenseId,

      reference_type: 'expense_cancel',

      notes: `عكس مصروف ملغي #${expenseId}`,

      created_by: actorId,

      business_date: cancellationBusinessDate,

      shift_id: openShift?.id ?? null,
    });

    const reverseCashMovementId = Number(reverse.lastInsertRowid || 0);

    createCriticalActivityLog({
      user_id: actorId,
      approved_by: input.approved_by ?? null,
      action: 'expense_cancelled',

      entity: 'expenses',

      entity_id: expenseId,

      details: JSON.stringify({
        title: expense.title,

        amount: expense.amount,

        payment_method: expense.payment_method,

        reason,

        transfer_fee_refunded: transferFeeRefunded,

        original_cash_movement_id: cashMovement.id,

        reverse_cash_movement_id: reverseCashMovementId,

        shift_id: openShift?.id ?? null,
      }),
    });

    return {
      success: true,

      id: expenseId,

      cancelled_shift_id: openShift?.id ?? null,

      reverse_cash_movement_id: reverseCashMovementId,
    };
  });

  return tx();
}
