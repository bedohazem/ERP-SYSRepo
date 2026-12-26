import { getDb } from '../db';
import { listSaleExchanges } from './sales-exchange.repo';

import { getCashAccountBalances } from './cash.repo';
import { getCustomerRefundFee } from './customer-refund-fees.repo';

import { getVariantStock } from './inventory.repo';

import {
  updateSaleReturn,
  updateSaleExchange,
  type UpdateSaleReturnInput,
  type UpdateSaleExchangeInput,
} from './sales-corrections.repo';

import { roundMoney } from '../../../shared/money';

type Kind = 'return' | 'exchange';

type OriginalOperation = {
  id: number;
  original_sale_id: number;
  payment_method: string | null;
  difference_amount?: number | null;
  refund_amount?: number | null;
  cash_refund_amount: number | null;
  cash_collection_amount?: number | null;
  debt_reduction_amount: number | null;
};

export type SaleCorrectionPreview = {
  // ERP_EDIT_ACTUAL_PROMO_PRICES_V14
  exchange_item_prices?: Array<{
    promotion_unit_id: number;
    new_variant_id: number;
    net_unit_price: number;
  }>;
  kind: Kind;
  operation_id: number;
  original_sale_id: number;

  previous: {
    payment_method: string | null;
    value: number;
    cash_collection: number;
    cash_refund: number;
    transfer_fee: number;
    debt_reduction: number;
  };

  proposed: {
    replacement_id: number;
    payment_method: string | null;
    value: number;
    cash_collection: number;
    cash_refund: number;
    transfer_fee: number;
    debt_reduction: number;
  };

  cash_accounts: Array<{
    account: string;
    before: number;
    after: number;
    delta: number;
  }>;

  inventory: Array<{
    variant_id: number;
    before: number;
    after: number;
    delta: number;
  }>;

  customer: {
    customer_id: number;
    balance_before: number;
    balance_after: number;
    balance_delta: number;
    points_before: number;
    points_after: number;
    points_delta: number;
  } | null;
};

function readAccounts(actorId: number) {
  const actor = getDb()
    .prepare('SELECT role FROM users WHERE id=? AND is_active=1')
    .get(actorId) as { role: string } | undefined;
  if (!actor) throw new Error('المستخدم غير موجود أو غير مفعل');
  return getCashAccountBalances(actor.role).map(({ value, balance }) => ({
    account: value,
    balance,
  }));
}

function readInventory(variantIds: number[]) {
  return variantIds.map((variantId) => ({
    variant_id: variantId,
    stock: getVariantStock(variantId),
  }));
}

function readCustomer(saleId: number) {
  const row = getDb()
    .prepare(
      'SELECT c.id, c.balance, c.points_balance FROM sales s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?',
    )
    .get(saleId) as
    | {
        id: number;
        balance: number;
        points_balance: number;
      }
    | undefined;

  return row || null;
}

function collectAffectedVariants(
  kind: Kind,
  operationId: number,
  proposedItems: Array<{
    variant_id?: number;
    new_variant_id?: number;
    promotion_unit_id?: number;
  }>,
) {
  const db = getDb();

  const ids = new Set<number>();

  const add = (value: unknown) => {
    const id = Number(value);

    if (Number.isSafeInteger(id) && id > 0) {
      ids.add(id);
    }
  };

  if (kind === 'return') {
    const previous = db
      .prepare('SELECT variant_id FROM sale_return_items WHERE return_id = ?')
      .all(operationId) as Array<{
      variant_id: number;
    }>;

    for (const item of previous) {
      add(item.variant_id);
    }
  } else {
    const previous = db
      .prepare(
        'SELECT old_variant_id, new_variant_id FROM sale_exchange_items WHERE exchange_id = ?',
      )
      .all(operationId) as Array<{
      old_variant_id: number;
      new_variant_id: number;
    }>;

    for (const item of previous) {
      add(item.old_variant_id);
      add(item.new_variant_id);
    }
  }

  const getUnit = db.prepare(
    'SELECT current_variant_id FROM sale_promotion_units WHERE id = ?',
  );

  for (const item of proposedItems) {
    add(item.variant_id);
    add(item.new_variant_id);

    if (item.promotion_unit_id) {
      const unit = getUnit.get(item.promotion_unit_id) as
        | {
            current_variant_id: number;
          }
        | undefined;

      add(unit?.current_variant_id);
    }
  }

  return [...ids].sort((a, b) => a - b);
}

function readOriginal(kind: Kind, id: number) {
  const table = kind === 'return' ? 'sale_returns' : 'sale_exchanges';

  const row = getDb()
    .prepare('SELECT * FROM ' + table + ' WHERE id = ?')
    .get(id) as OriginalOperation | undefined;

  if (!row) {
    throw new Error(
      kind === 'return'
        ? 'مرتجع البيع غير موجود'
        : 'عملية الاستبدال غير موجودة',
    );
  }

  return row;
}

function runPreview(
  kind: Kind,
  operationId: number,
  actorId: number,
  items: Array<{
    variant_id?: number;
    new_variant_id?: number;
    promotion_unit_id?: number;
  }>,
  execute: () =>
    ReturnType<typeof updateSaleReturn> | ReturnType<typeof updateSaleExchange>,
): SaleCorrectionPreview {
  const db = getDb();

  const affectedVariants = collectAffectedVariants(kind, operationId, items);

  /*
   * A unique sentinel guarantees rollback
   * even when every correction step succeeds.
   */
  const rollbackSignal = {};

  let output: SaleCorrectionPreview | null = null;

  try {
    db.transaction(() => {
      const original = readOriginal(kind, operationId);

      const previousFee =
        getCustomerRefundFee(
          kind === 'return' ? 'sale_return' : 'sale_exchange',
          operationId,
        )?.amount ?? 0;

      const accountsBefore = readAccounts(actorId);

      const inventoryBefore = readInventory(affectedVariants);

      const customerBefore = readCustomer(original.original_sale_id);

      /*
       * Reuse the real correction engine:
       * old reversal + new operation.
       */
      const result = execute();

      const accountsAfter = readAccounts(actorId);

      const inventoryAfter = readInventory(affectedVariants);

      const customerAfter = readCustomer(original.original_sale_id);

      const isReturn = 'return_value' in result;

      const proposedValue = isReturn
        ? Number(result.return_value)
        : Number(result.difference_amount);

      const collection = isReturn ? 0 : Number(result.amount_to_collect || 0);

      const refund = isReturn
        ? Number(result.refundAmount || 0)
        : Number(result.amount_to_refund || 0);

      const replacementId = isReturn
        ? Number(result.returnId)
        : Number(result.exchangeId);
      const exchangeItemPrices = isReturn
        ? []
        : (
            listSaleExchanges({
              search: 'EXC-' + replacementId,
              limit: 1,
            }).rows.find((row: any) => Number(row.id) === replacementId)
              ?.items || []
          ).map((item: any) => ({
            promotion_unit_id: Number(item.promotion_unit_id),
            new_variant_id: Number(item.new_variant_id),
            net_unit_price: Number(
              item.new_offer_unit_price ?? item.new_unit_price,
            ),
          }));

      output = {
        kind,
        exchange_item_prices: exchangeItemPrices,
        operation_id: operationId,
        original_sale_id: original.original_sale_id,

        previous: {
          payment_method: original.payment_method,

          value: roundMoney(
            Number(
              kind === 'return'
                ? original.refund_amount || 0
                : original.difference_amount || 0,
            ),
          ),

          cash_collection: roundMoney(
            Number(original.cash_collection_amount || 0),
          ),

          cash_refund: roundMoney(Number(original.cash_refund_amount || 0)),

          transfer_fee: previousFee,

          debt_reduction: roundMoney(
            Number(original.debt_reduction_amount || 0),
          ),
        },

        proposed: {
          replacement_id: replacementId,

          payment_method: result.payment_method,

          value: roundMoney(proposedValue),

          cash_collection: roundMoney(collection),

          cash_refund: roundMoney(refund),

          transfer_fee: result.transfer_fee,

          debt_reduction: roundMoney(Number(result.debt_reduction_amount || 0)),
        },

        cash_accounts: accountsBefore.map((before) => {
          const after = accountsAfter.find(
            (row) => row.account === before.account,
          );
          if (!after) throw new Error('تغيرت الحسابات أثناء المعاينة');

          return {
            account: before.account,
            before: before.balance,
            after: after.balance,

            delta: roundMoney(after.balance - before.balance),
          };
        }),

        inventory: inventoryBefore
          .map((before, index) => {
            const after = inventoryAfter[index];

            return {
              variant_id: before.variant_id,
              before: before.stock,
              after: after.stock,
              delta: after.stock - before.stock,
            };
          })
          .filter((item) => item.delta !== 0),

        customer:
          customerBefore && customerAfter
            ? {
                customer_id: customerBefore.id,

                balance_before: customerBefore.balance,

                balance_after: customerAfter.balance,

                balance_delta: roundMoney(
                  customerAfter.balance - customerBefore.balance,
                ),

                points_before: customerBefore.points_balance,

                points_after: customerAfter.points_balance,

                points_delta:
                  customerAfter.points_balance - customerBefore.points_balance,
              }
            : null,
      };

      /*
       * This MUST throw. No preview write
       * is permitted to reach the database.
       */
      throw rollbackSignal;
    })();
  } catch (error) {
    if (error !== rollbackSignal) {
      throw error;
    }
  }

  if (!output) {
    throw new Error('تعذر إنشاء معاينة التعديل');
  }

  return output;
}

export function previewSaleReturnCorrection(input: UpdateSaleReturnInput) {
  return runPreview(
    'return',
    input.return_id,
    input.actor_id,
    input.items,
    () => updateSaleReturn(input),
  );
}

export function previewSaleExchangeCorrection(input: UpdateSaleExchangeInput) {
  return runPreview(
    'exchange',
    input.exchange_id,
    input.actor_id,
    input.items,
    () => updateSaleExchange(input),
  );
}
