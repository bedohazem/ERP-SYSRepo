import { assertPaymentMethodChange } from './payment-method-settings.repo';
import { getDb } from '../db';
import {
  appendOperationDateFilters,
  operationAccountingDateSql,
  type OperationDateBasis,
} from '../operation-date-sql';
import { createCashMovement, resolveCashAccount } from './cash.repo';
import {
  calculateSaleEarnedPoints,
  getSaleCurrentState,
} from './sales-current-state.repo';
import { ensureRegularSaleUnits, syncCustomerTotalSpent } from './sales.repo';
import {
  getCustomerRefundFee,
  recordCustomerRefundFee,
  refundCustomerRefundFee,
  resolveCustomerRefundFee,
} from './customer-refund-fees.repo';
import { getRetainedOriginalNormalDiscount } from './sales-normal-discount.repo';
import {
  getAttributableOpenCashShift,
  getOpenCashShift,
  resolveFinancialOperationShift,
} from './cash-shifts.repo';
import { resolveFinancialBusinessDate } from '../financial-business-date';
import {
  getInventoryCostState,
  issueStockAtAverageCost,
  issueStockForCostReversal,
  receiveStockAtCost,
} from '../inventory-cost';
import { assertDiscountLimit } from './sales-discount-limit.repo';
import { calculateExchangeDiscount } from '../../../shared/exchange-discount';
import { roundCost, roundMoney } from '../../../shared/money';
import { calculateActivePromotionsForSale } from './promotions.repo';

export type CreateSaleExchangeInput = {
  original_sale_id: number;
  user_id: number;
  payment_method?: string | null;

  /** رسوم رد الفرق للعميل؛ undefined = المحسوبة من إعدادات الحساب. */
  transfer_fee?: number;

  /** حساب العملية قبل التعديل؛ يظل مقبولًا حتى لو تعطل. */
  previous_account?: string | null;
  reason?: string | null;
  discount_type?: 'amount' | 'percent';
  discount_input?: number;
  discount_limit_override_approved_by?: number | null;
  /** نسبة خصم الاستبدال قبل تعديله. */
  previous_discount_percent?: number;

  items: Array<{
    promotion_unit_id: number;
    new_variant_id: number;
  }>;
};

export type CancelSaleExchangeInput = {
  exchange_id: number;

  /** true لو الرسوم رجعت أو التحويل ما اتبعتش أصلًا. */
  refund_transfer_fee?: boolean;

  /** true لو التحصيل رجع للعميل بتحويل عليه رسوم. */
  charge_transfer_fee?: boolean;

  reason?: string | null;

  actor_id?: number | null;
};

export type ListSaleExchangesInput = {
  search?: string;

  date_from?: string;
  date_to?: string;
  date_basis?: OperationDateBasis;
  shift_id?: number | null;

  status?: 'all' | 'active' | 'cancelled';
  payment_method?: string | null;
  actor_id?: number | null;

  limit?: number;
  offset?: number;
};

type ExchangeUnitState = {
  id: number;

  current_variant_id: number;

  current_unit_price: number;
  current_list_unit_price: number;
  current_promotion_discount_value: number | null;
  current_exchange_discount_value: number;
  current_unit_cost: number | null;
  current_cost_value: number | null;
  current_is_gift: number;
};

type PromotionSnapshotRow = {
  sale_id: number;
  promotion_id: number;
  promotion_name: string;
  promotion_type: string;
  promotion_value: number;
  buy_qty: number | null;
  free_qty: number | null;
  scope_type: string;
  category_id: number | null;
  product_ids_json: string;
};

type PromotionUnitRow = {
  id: number;
  sale_id: number;
  original_sale_item_id: number;
  promotion_group_id: string;

  original_variant_id: number;
  current_variant_id: number;

  original_unit_price: number;
  current_unit_price: number;
  original_list_unit_price: number | null;
  current_list_unit_price: number | null;
  current_promotion_discount_value: number | null;
  current_exchange_discount_value: number;
  original_unit_cost: number | null;
  current_unit_cost: number | null;
  original_cost_value: number | null;
  current_cost_value: number | null;
  original_is_gift: number;
  current_is_gift: number;

  is_returned: number;
};

type ExchangeVariantRow = {
  variant_id: number;
  product_id: number;
  product_name: string;
  category_id: number | null;

  barcode: string | null;
  size: string | null;
  color: string | null;

  buy_price: number;
  average_cost: number;
  sell_price: number;
  list_unit_price: number;
};

function isSaleExchangeAdmin(actorIdInput: number) {
  const actorId = Number(actorIdInput || 0);

  if (!Number.isInteger(actorId) || actorId <= 0) {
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

function parseProductIds(value: string) {
  try {
    const parsed = JSON.parse(value || '[]');

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.map(Number).filter((id) => Number.isFinite(id) && id > 0);
  } catch {
    return [];
  }
}

function getPromotionIdFromGroupId(value?: string | null) {
  const match = String(value || '').match(/_promotion_(\d+)_bundle_/);

  const promotionId = Number(match?.[1] || 0);

  return promotionId > 0 ? promotionId : null;
}

function normalizePromotionSnapshot(
  snapshot: PromotionSnapshotRow | null | undefined,
) {
  if (!snapshot) {
    return null;
  }

  return {
    ...snapshot,

    product_ids: parseProductIds(snapshot.product_ids_json),
  };
}

function parseExchangeStateJson(
  value: unknown,
  label: string,
): ExchangeUnitState[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(String(value || '[]'));
  } catch {
    throw new Error(`بيانات ${label} غير صالحة`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`بيانات ${label} غير مكتملة`);
  }

  return parsed.map((raw: any) => {
    const id = Number(raw?.id);

    const variantId = Number(raw?.current_variant_id);

    const unitPrice = Number(raw?.current_unit_price);

    const listUnitPrice = Math.max(
      unitPrice,

      Number(raw?.current_list_unit_price ?? raw?.current_unit_price ?? 0),
    );

    const rawPromotionDiscount = raw?.current_promotion_discount_value;

    const promotionDiscount =
      rawPromotionDiscount === null || rawPromotionDiscount === undefined
        ? null
        : Number(rawPromotionDiscount);

    const exchangeUnitDiscount = Number(
      raw?.current_exchange_discount_value ?? 0,
    );

    const rawCost = raw?.current_unit_cost;

    const unitCost =
      rawCost === null || rawCost === undefined ? null : Number(rawCost);

    const rawCostValue = raw?.current_cost_value;

    const costValue =
      rawCostValue === null || rawCostValue === undefined
        ? unitCost
        : Number(rawCostValue);

    const isGift = Number(raw?.current_is_gift || 0) === 1 ? 1 : 0;

    if (
      !id ||
      !variantId ||
      !Number.isFinite(unitPrice) ||
      (unitCost !== null && !Number.isFinite(unitCost)) ||
      (costValue !== null && !Number.isFinite(costValue)) ||
      (promotionDiscount !== null &&
        (!Number.isFinite(promotionDiscount) || promotionDiscount < 0)) ||
      !Number.isFinite(exchangeUnitDiscount) ||
      exchangeUnitDiscount < 0
    ) {
      throw new Error(`بيانات ${label} غير مكتملة`);
    }

    return {
      id,

      current_variant_id: variantId,

      current_unit_price: unitPrice,
      current_list_unit_price: listUnitPrice,
      current_promotion_discount_value:
        promotionDiscount === null ? null : roundMoney(promotionDiscount),
      current_exchange_discount_value: roundMoney(exchangeUnitDiscount),
      current_unit_cost: unitCost,
      current_cost_value: costValue === null ? null : roundCost(costValue),
      current_is_gift: isGift,
    };
  });
}

function getCurrentStock(db: ReturnType<typeof getDb>, variantId: number) {
  const row = db
    .prepare(
      `
      SELECT
        IFNULL(
          SUM(
            CASE
              WHEN type = 'in'
                THEN quantity
              WHEN type = 'out'
                THEN -quantity
              ELSE 0
            END
          ),
          0
        ) AS stock

      FROM stock_movements
      WHERE variant_id = ?
      `,
    )
    .get(variantId) as
    | {
        stock: number;
      }
    | undefined;

  return Number(row?.stock || 0);
}

function getExchangeVariant(db: ReturnType<typeof getDb>, variantId: number) {
  return db
    .prepare(
      `
      SELECT
        v.id AS variant_id,
        v.product_id,
        p.name AS product_name,
        p.category_id,

        v.barcode,
        v.size,
        v.color,
        v.buy_price,
        v.average_cost,

        v.sell_price
          AS list_unit_price,

        CASE
          WHEN v.discount_price IS NOT NULL
            AND v.discount_price > 0
            AND v.discount_price < v.sell_price
          THEN v.discount_price
          ELSE v.sell_price
        END AS sell_price

      FROM product_variants v

      JOIN products p
        ON p.id = v.product_id

      WHERE v.id = ?
        AND v.is_active = 1
        AND p.is_active = 1

      LIMIT 1
      `,
    )
    .get(variantId) as ExchangeVariantRow | undefined;
}

const REGULAR_EXCHANGE_GROUP_PREFIX = 'regular:';

function isRegularExchangeGroup(value?: string | null) {
  return String(value || '').startsWith(REGULAR_EXCHANGE_GROUP_PREFIX);
}

function isVariantInsideSnapshot(
  variant: ExchangeVariantRow,
  snapshot: PromotionSnapshotRow,
) {
  if (snapshot.scope_type === 'all') {
    return true;
  }

  if (snapshot.scope_type === 'category') {
    return Number(variant.category_id) === Number(snapshot.category_id);
  }

  if (snapshot.scope_type === 'products') {
    const productIds = new Set(parseProductIds(snapshot.product_ids_json));

    return productIds.has(Number(variant.product_id));
  }

  return false;
}

export function getSaleExchangeState(saleIdInput: number) {
  const db = getDb();
  const saleId = Number(saleIdInput);

  if (!saleId) {
    throw new Error('رقم الفاتورة غير صحيح');
  }

  const sale = db
    .prepare(
      `
      SELECT *
      FROM sales
      WHERE id = ?
        AND IFNULL(type, 'sale') = 'sale'
      LIMIT 1
      `,
    )
    .get(saleId) as any;

  if (!sale) {
    throw new Error('الفاتورة الأصلية غير موجودة');
  }

  if (sale.cancelled_at) {
    throw new Error('لا يمكن عمل استبدال على فاتورة ملغاة');
  }

  ensureRegularSaleUnits(db, saleId);

  const snapshotRows = db
    .prepare(
      `
    SELECT *

    FROM sale_promotion_snapshots

    WHERE sale_id = ?

    ORDER BY
      promotion_id ASC
    `,
    )
    .all(saleId) as PromotionSnapshotRow[];

  const normalizedSnapshots = snapshotRows
    .map(normalizePromotionSnapshot)
    .filter(Boolean);

  const snapshotByPromotionId = new Map<number, PromotionSnapshotRow>(
    snapshotRows.map((snapshot) => [Number(snapshot.promotion_id), snapshot]),
  );

  const units = db
    .prepare(
      `
      SELECT
        spu.*,

        CASE
          WHEN spu.promotion_group_id LIKE 'regular:%'
          THEN COALESCE(
            spu.current_promotion_discount_value,

            MAX(
              0,
              COALESCE(si.promotion_discount_value, 0)
            ) / MAX(
              1,
              COALESCE(si.quantity, 1)
            )
          )

          WHEN spu.current_is_gift = 1
          THEN spu.current_unit_price

          ELSE 0
        END AS effective_promotion_discount_value,

        p.id AS current_product_id,
        p.name AS current_product_name,
        p.category_id AS current_category_id,

        v.barcode AS current_barcode,
        v.size AS current_size,
        v.color AS current_color

      FROM sale_promotion_units spu

      JOIN product_variants v
        ON v.id = spu.current_variant_id

      JOIN products p
        ON p.id = v.product_id

      LEFT JOIN sale_items si
        ON si.id = spu.original_sale_item_id

      WHERE spu.sale_id = ?

      ORDER BY
        spu.promotion_group_id ASC,
        spu.id ASC
      `,
    )
    .all(saleId) as any[];

  const groupMap = new Map<
    string,
    {
      promotion_group_id: string;

      group_kind: 'promotion' | 'regular';

      promotion_id: number | null;

      promotion_snapshot: ReturnType<typeof normalizePromotionSnapshot>;

      units: any[];
    }
  >();

  for (const unit of units) {
    const groupId = String(unit.promotion_group_id);

    const current = groupMap.get(groupId);

    if (current) {
      current.units.push(unit);

      continue;
    }

    const isRegular = isRegularExchangeGroup(groupId);

    const promotionId = isRegular ? null : getPromotionIdFromGroupId(groupId);

    const promotionSnapshot = promotionId
      ? normalizePromotionSnapshot(snapshotByPromotionId.get(promotionId))
      : null;

    groupMap.set(groupId, {
      promotion_group_id: groupId,

      group_kind: isRegular ? 'regular' : 'promotion',

      promotion_id: promotionId,

      promotion_snapshot: promotionSnapshot,

      units: [unit],
    });
  }

  const currentState = getSaleCurrentState(saleId);

  return {
    sale,
    snapshot: normalizedSnapshots.length === 1 ? normalizedSnapshots[0] : null,

    snapshots: normalizedSnapshots,
    groups: Array.from(groupMap.values()).map((group) => ({
      ...group,

      /*
       * الخصم الأصلي الذي سيظل مستحقًا
       * بعد استبدال هذه المجموعة.
       *
       * المجموعة العادية:
       * نستبعد نصيب القطعة الأصلية.
       *
       * عرض اشتري وخد:
       * لا نستبعد أي خصم إضافي.
       *
       * نستخدم نفس Helper الخاص بالـBackend
       * حتى لا تختلف معاينة الشاشة
       * عن الحساب المحاسبي الفعلي.
       */
      retained_normal_discount_after_exchange:
        getRetainedOriginalNormalDiscount(
          saleId,

          Number(currentState.financials.original_normal_discount_value || 0),

          group.group_kind === 'regular'
            ? group.units.map((unit) => Number(unit.id))
            : [],
        ),
    })),
    payments: currentState.current_receipt.payments || [],

    financials: currentState.financials,

    loyalty_snapshot: currentState.loyalty_snapshot,
  };
}

export function createSaleExchange(input: CreateSaleExchangeInput) {
  const db = getDb();

  const saleId = Number(input.original_sale_id);
  const userId = Number(input.user_id);

  if (!saleId) {
    throw new Error('رقم الفاتورة الأصلية مطلوب');
  }

  if (!userId) {
    throw new Error('المستخدم مطلوب');
  }

  if (!input.items?.length) {
    throw new Error('لا توجد أصناف للاستبدال');
  }

  const discountType = input.discount_type ?? 'amount';
  const discountInput = Number(input.discount_input ?? 0);
  if (discountType !== 'amount' && discountType !== 'percent') {
    throw new Error('نوع خصم الاستبدال غير صحيح');
  }
  if (
    !Number.isFinite(discountInput) ||
    discountInput < 0 ||
    (discountType === 'percent' && discountInput > 100)
  ) {
    throw new Error('قيمة خصم الاستبدال غير صحيحة');
  }

  const normalizedItems = input.items.map((item) => ({
    promotion_unit_id: Number(item.promotion_unit_id),
    new_variant_id: Number(item.new_variant_id),
  }));

  for (const item of normalizedItems) {
    if (!item.promotion_unit_id) {
      throw new Error('وحدة العرض المطلوب استبدالها غير صحيحة');
    }

    if (!item.new_variant_id) {
      throw new Error('الصنف البديل غير صحيح');
    }
  }

  const uniqueUnitIds = new Set(
    normalizedItems.map((item) => item.promotion_unit_id),
  );

  if (uniqueUnitIds.size !== normalizedItems.length) {
    throw new Error('لا يمكن اختيار نفس قطعة العرض أكثر من مرة');
  }

  const tx = db.transaction(() => {
    const sale = db
      .prepare(
        `
        SELECT *
        FROM sales
        WHERE id = ?
          AND IFNULL(type, 'sale') = 'sale'
        LIMIT 1
        `,
      )
      .get(saleId) as any;

    if (!sale) {
      throw new Error('الفاتورة الأصلية غير موجودة');
    }

    if (sale.cancelled_at) {
      throw new Error('لا يمكن عمل استبدال على فاتورة ملغاة');
    }

    ensureRegularSaleUnits(db, saleId);

    const getUnit = db.prepare(
      `
      SELECT *
      FROM sale_promotion_units
      WHERE id = ?
        AND sale_id = ?
      LIMIT 1
      `,
    );

    const selectedUnits = normalizedItems.map((item) => {
      const unit = getUnit.get(item.promotion_unit_id, saleId) as
        PromotionUnitRow | undefined;

      if (!unit) {
        throw new Error('قطعة الاستبدال غير موجودة داخل الفاتورة');
      }

      if (Number(unit.is_returned) === 1) {
        throw new Error('لا يمكن استبدال قطعة تم إرجاعها بالفعل');
      }

      return unit;
    });

    const promotionGroupId = String(selectedUnits[0].promotion_group_id);

    if (
      selectedUnits.some(
        (unit) => String(unit.promotion_group_id) !== promotionGroupId,
      )
    ) {
      throw new Error(
        'عملية الاستبدال الواحدة يجب أن تكون داخل مجموعة واحدة فقط',
      );
    }

    const isRegularExchange = isRegularExchangeGroup(promotionGroupId);

    const groupPromotionId = isRegularExchange
      ? null
      : getPromotionIdFromGroupId(promotionGroupId);

    const snapshot =
      !isRegularExchange && groupPromotionId
        ? (db
            .prepare(
              `
          SELECT *

          FROM
            sale_promotion_snapshots

          WHERE
            sale_id = ?

            AND
              promotion_id = ?

          LIMIT 1
          `,
            )
            .get(saleId, groupPromotionId) as PromotionSnapshotRow | undefined)
        : undefined;

    const groupUnits = db
      .prepare(
        `
        SELECT *
        FROM sale_promotion_units
        WHERE sale_id = ?
          AND promotion_group_id = ?
        ORDER BY id ASC
        `,
      )
      .all(saleId, promotionGroupId) as PromotionUnitRow[];

    let freeQty = 0;

    if (isRegularExchange) {
      /*
       * كل قطعة عادية لها Group مستقل.
       * لذلك الاستبدال العادي = قطعة واحدة.
       */
      if (groupUnits.length !== 1 || selectedUnits.length !== 1) {
        throw new Error('بيانات قطعة الاستبدال غير صحيحة');
      }

      if (Number(groupUnits[0].is_returned || 0) === 1) {
        throw new Error('القطعة تم إرجاعها بالفعل');
      }
    } else {
      if (!snapshot) {
        throw new Error(
          'لا يمكن استبدال عرض قديم لا يحتوي على نسخة محفوظة من شروط العرض',
        );
      }

      if (snapshot.promotion_type !== 'buy_x_get_y') {
        throw new Error('الاستبدال الخاص بالعرض متاح لعروض اشتري وخد فقط');
      }

      const buyQty = Math.floor(Number(snapshot.buy_qty || 0));

      freeQty = Math.floor(Number(snapshot.free_qty || 0));

      if (buyQty <= 0 || freeQty <= 0) {
        throw new Error('شروط العرض الأصلي غير صالحة للاستبدال');
      }

      const groupSize = buyQty + freeQty;

      if (groupUnits.length !== groupSize) {
        throw new Error('بيانات العرض المحفوظة غير مكتملة');
      }

      if (groupUnits.some((unit) => Number(unit.is_returned) === 1)) {
        throw new Error('لا يمكن استبدال عرض تم إرجاعه');
      }

      if (
        normalizedItems.length !== 1 &&
        normalizedItems.length !== groupSize
      ) {
        throw new Error(
          'الاستبدال داخل العرض مسموح لقطعة واحدة أو العرض كاملًا فقط',
        );
      }
    }
    const replacementMap = new Map<number, ExchangeVariantRow>();

    const outgoingQuantities = new Map<number, number>();

    const incomingQuantities = new Map<number, number>();

    for (let index = 0; index < normalizedItems.length; index += 1) {
      const request = normalizedItems[index];

      const unit = selectedUnits[index];

      if (request.new_variant_id === Number(unit.current_variant_id)) {
        throw new Error('الصنف البديل هو نفس الصنف الحالي');
      }

      const newVariant = getExchangeVariant(db, request.new_variant_id);

      if (!newVariant) {
        throw new Error('الصنف البديل غير موجود أو غير فعال');
      }

      if (
        !isRegularExchange &&
        !isVariantInsideSnapshot(newVariant, snapshot!)
      ) {
        throw new Error('الصنف البديل خارج نطاق العرض الأصلي');
      }

      replacementMap.set(unit.id, newVariant);

      outgoingQuantities.set(
        newVariant.variant_id,
        Number(outgoingQuantities.get(newVariant.variant_id) || 0) + 1,
      );

      incomingQuantities.set(
        Number(unit.current_variant_id),
        Number(incomingQuantities.get(Number(unit.current_variant_id)) || 0) +
          1,
      );
    }

    for (const [variantId, requiredQty] of outgoingQuantities.entries()) {
      const availableStock = getCurrentStock(db, variantId);

      const incomingQty = Number(incomingQuantities.get(variantId) || 0);

      if (availableStock + incomingQty < requiredQty) {
        throw new Error(
          `المخزون غير كافٍ للصنف البديل. المتاح: ${availableStock}`,
        );
      }
    }
    /*
     * نطبق العروض النشطة على البديل
     * عند الاستبدال العادي فقط.
     *
     * مجموعات اشتري وخد الأصلية لها
     * حساب مستقل وفق Snapshot وقت البيع.
     */
    const regularReplacementPromotion = isRegularExchange
      ? calculateActivePromotionsForSale(
          selectedUnits.map((unit) => {
            const replacement = replacementMap.get(Number(unit.id));

            if (!replacement) {
              throw new Error('تعذر حساب عرض الصنف البديل');
            }

            return {
              variant_id: replacement.variant_id,
              quantity: 1,
              unit_price: Number(replacement.sell_price),
            };
          }),
        )
      : null;

    const beforeState = groupUnits.map((unit) => ({
      id: Number(unit.id),

      current_variant_id: Number(unit.current_variant_id),

      current_unit_price: Number(unit.current_unit_price),
      current_exchange_discount_value: Math.max(
        0,
        Number(unit.current_exchange_discount_value || 0),
      ),
      current_promotion_discount_value:
        unit.current_promotion_discount_value === null ||
        unit.current_promotion_discount_value === undefined
          ? null
          : Number(unit.current_promotion_discount_value),
      current_list_unit_price: Math.max(
        Number(unit.current_unit_price || 0),

        Number(unit.current_list_unit_price ?? unit.current_unit_price ?? 0),
      ),
      current_unit_cost: Number(unit.current_unit_cost || 0),
      current_cost_value: roundCost(
        Number(unit.current_cost_value ?? unit.current_unit_cost ?? 0),
      ),
      current_is_gift: Number(unit.current_is_gift),
    }));

    const oldGroupTotal = roundMoney(
      beforeState.reduce(
        (total, unit) =>
          total + (unit.current_is_gift === 1 ? 0 : unit.current_unit_price),
        0,
      ),
    );

    const afterState = beforeState.map((unit) => {
      const replacement = replacementMap.get(unit.id);

      if (!replacement) {
        return {
          ...unit,
        };
      }

      return {
        ...unit,

        current_variant_id: replacement.variant_id,

        current_unit_price: Number(replacement.sell_price),
        current_promotion_discount_value: isRegularExchange
          ? roundMoney(
              Number(regularReplacementPromotion?.item_discounts[0] || 0),
            )
          : unit.current_promotion_discount_value,
        current_list_unit_price: Math.max(
          Number(replacement.sell_price),

          Number(replacement.list_unit_price ?? replacement.sell_price),
        ),
        current_unit_cost: Number(
          replacement.average_cost ?? replacement.buy_price ?? 0,
        ),
        current_cost_value: roundCost(
          Number(replacement.average_cost ?? replacement.buy_price ?? 0),
        ),
      };
    });

    if (isRegularExchange) {
      for (const unit of afterState) {
        unit.current_is_gift = 0;
      }
    } else {
      const giftUnitIds = new Set(
        [...afterState]
          .sort(
            (a, b) =>
              a.current_unit_price - b.current_unit_price || a.id - b.id,
          )
          .slice(0, freeQty)
          .map((unit) => unit.id),
      );

      for (const unit of afterState) {
        unit.current_is_gift = giftUnitIds.has(unit.id) ? 1 : 0;
      }
    }

    const newGroupTotal = roundMoney(
      afterState.reduce(
        (total, unit) =>
          total + (unit.current_is_gift === 1 ? 0 : unit.current_unit_price),
        0,
      ),
    );

    /*
     * The settlement must be based on the
     * CURRENT NET INVOICE, not only the
     * raw promotion bundle.
     *
     * This prevents over-refunding when the
     * original sale also had a normal or
     * loyalty discount.
     */
    const currentStateBefore = getSaleCurrentState(saleId);
    const loyaltySnapshot = currentStateBefore.loyalty_snapshot;

    const loyaltySnapshotIsExact = Boolean(loyaltySnapshot?.is_exact);

    const hasHistoricalLoyaltyActivity =
      Number(sale.loyalty_points_earned || 0) > 0 ||
      Number(sale.loyalty_points_redeemed || 0) > 0 ||
      Number(sale.loyalty_discount_value || 0) > 0;

    if (!loyaltySnapshotIsExact && hasHistoricalLoyaltyActivity) {
      throw new Error(
        'لا يمكن إعادة حساب نقاط هذه الفاتورة القديمة بأمان لأن شروط النقاط الأصلية غير محفوظة',
      );
    }

    const loyaltyEnabled =
      loyaltySnapshotIsExact && Boolean(loyaltySnapshot?.enabled);

    const earnAmount = Math.max(0, Number(loyaltySnapshot?.earn_amount || 0));

    const earnPoints = Math.max(0, Number(loyaltySnapshot?.earn_points || 0));

    const pointValue = Math.max(0, Number(loyaltySnapshot?.point_value || 0));
    const minRedeemPoints = Math.max(
      0,
      Math.floor(Number(loyaltySnapshot?.min_redeem_points || 0)),
    );

    const beforeGroupGross = roundMoney(
      beforeState.reduce(
        (total, unit) => total + Number(unit.current_unit_price || 0),
        0,
      ),
    );

    const originalRegularItem = isRegularExchange
      ? (db
          .prepare(
            `
        SELECT
          promotion_discount_value,
          quantity
        FROM sale_items
        WHERE id = ?
        LIMIT 1
        `,
          )
          .get(Number(groupUnits[0].original_sale_item_id)) as
          | {
              promotion_discount_value: number;
              quantity: number;
            }
          | undefined)
      : null;

    const originalRegularDiscountPerUnit = isRegularExchange
      ? Number(originalRegularItem?.promotion_discount_value || 0) /
        Math.max(1, Number(originalRegularItem?.quantity || 1))
      : 0;

    const beforeGroupPromotionDiscount = roundMoney(
      beforeState.reduce(
        (total, unit) =>
          total +
          (isRegularExchange
            ? Number(
                unit.current_promotion_discount_value ??
                  originalRegularDiscountPerUnit,
              )
            : unit.current_is_gift === 1
              ? Number(unit.current_unit_price || 0)
              : 0),
        0,
      ),
    );

    const afterGroupGross = roundMoney(
      afterState.reduce(
        (total, unit) => total + Number(unit.current_unit_price || 0),
        0,
      ),
    );

    const beforeGroupListGross = roundMoney(
      beforeState.reduce(
        (total, unit) =>
          total +
          Number(unit.current_list_unit_price ?? unit.current_unit_price ?? 0),
        0,
      ),
    );

    const afterGroupListGross = roundMoney(
      afterState.reduce(
        (total, unit) =>
          total +
          Number(unit.current_list_unit_price ?? unit.current_unit_price ?? 0),
        0,
      ),
    );

    const afterGroupPromotionDiscount = roundMoney(
      afterState.reduce(
        (total, unit) =>
          total +
          (isRegularExchange
            ? Number(unit.current_promotion_discount_value || 0)
            : Number(unit.current_is_gift || 0) === 1
              ? Number(unit.current_unit_price || 0)
              : 0),
        0,
      ),
    );

    const nextSubTotal = roundMoney(
      currentStateBefore.financials.current_sub_total -
        beforeGroupGross +
        afterGroupGross,
    );

    const nextListSubTotal = roundMoney(
      currentStateBefore.financials.current_list_sub_total -
        beforeGroupListGross +
        afterGroupListGross,
    );

    const nextProductDiscount = roundMoney(
      Math.max(0, nextListSubTotal - nextSubTotal),
    );

    const nextPromotionDiscount = Math.max(
      0,
      roundMoney(
        currentStateBefore.financials.current_promotion_discount_value -
          beforeGroupPromotionDiscount +
          afterGroupPromotionDiscount,
      ),
    );

    const nextAfterPromotion = Math.max(
      0,
      roundMoney(nextSubTotal - nextPromotionDiscount),
    );

    const retainedOriginalNormalDiscount = getRetainedOriginalNormalDiscount(
      saleId,
      currentStateBefore.financials.original_normal_discount_value,
      isRegularExchange ? selectedUnits.map((unit) => Number(unit.id)) : [],
    );

    const nextNormalDiscount = roundMoney(
      Math.min(retainedOriginalNormalDiscount, nextAfterPromotion),
    );

    const nextAfterNormal = Math.max(
      0,
      roundMoney(nextAfterPromotion - nextNormalDiscount),
    );

    const originalRedeemedPoints = Math.max(
      0,
      Math.floor(Number(sale.loyalty_points_redeemed || 0)),
    );

    const maxNextRedeemedPoints =
      loyaltyEnabled && pointValue > 0
        ? Math.min(
            originalRedeemedPoints,

            Math.floor((nextAfterNormal + 0.0000001) / pointValue),
          )
        : 0;

    const nextRedeemedPoints =
      maxNextRedeemedPoints > 0 && maxNextRedeemedPoints < minRedeemPoints
        ? 0
        : maxNextRedeemedPoints;

    const nextLoyaltyDiscount = roundMoney(nextRedeemedPoints * pointValue);

    const beforeExchangeDiscountGrandTotal = Math.max(
      0,
      roundMoney(nextAfterNormal - nextLoyaltyDiscount),
    );

    // Retain older exchange discounts on unchanged units and the exchanged group.
    // A NEW grant is limited to the extra payable difference, never a refund.
    const previousGroupDiscount = roundMoney(
      beforeState.reduce(
        (sum, unit) => sum + Number(unit.current_exchange_discount_value || 0),
        0,
      ),
    );
    const unchangedExchangeDiscount = Math.max(
      0,
      roundMoney(
        Number(
          currentStateBefore.financials.current_exchange_discount_value || 0,
        ) - previousGroupDiscount,
      ),
    );
    const exchangePayableUnits = afterState.map((unit) => ({
      id: unit.id,
      payable: Math.max(
        0,
        roundMoney(
          Number(unit.current_unit_price || 0) -
            (Number(unit.current_is_gift || 0) === 1
              ? Number(unit.current_unit_price || 0)
              : Number(unit.current_promotion_discount_value || 0)),
        ),
      ),
      existingDiscount: Number(unit.current_exchange_discount_value || 0),
    }));
    const groupPayable = exchangePayableUnits.reduce(
      (sum, unit) => sum + unit.payable,
      0,
    );
    const retainedGroupDiscount = Math.min(previousGroupDiscount, groupPayable);
    const provisionalNet = Math.max(
      0,
      roundMoney(
        beforeExchangeDiscountGrandTotal -
          unchangedExchangeDiscount -
          retainedGroupDiscount -
          Number(currentStateBefore.financials.total_return_value || 0),
      ),
    );
    const positiveDifference = Math.max(
      0,
      roundMoney(
        provisionalNet -
          Number(currentStateBefore.financials.net_grand_total || 0),
      ),
    );
    const exchangeDiscount = calculateExchangeDiscount({
      type: discountType,
      value: discountInput,
      positiveDifference,
      units: exchangePayableUnits,
    });
    const discountLimitOverridden = assertDiscountLimit({
      isAdmin: isSaleExchangeAdmin(userId),
      approvedBy: input.discount_limit_override_approved_by,
      base: positiveDifference,
      discount: exchangeDiscount.appliedDiscount,
      previousPercent: input.previous_discount_percent,
    });
    for (const unit of afterState) {
      unit.current_exchange_discount_value = Number(
        exchangeDiscount.allocatedByUnit.get(unit.id) || 0,
      );
    }
    const nextExchangeDiscount = roundMoney(
      unchangedExchangeDiscount + exchangeDiscount.nextGroupDiscount,
    );
    const nextGrandTotal = Math.max(
      0,
      roundMoney(beforeExchangeDiscountGrandTotal - nextExchangeDiscount),
    );

    /*
     * Existing returns remain historical
     * settled events. An exchange can only
     * affect what is still active.
     */
    const nextNetGrandTotal = Math.max(
      0,
      roundMoney(
        nextGrandTotal - currentStateBefore.financials.total_return_value,
      ),
    );

    const currentEarnedPoints = Math.max(
      0,
      Number(currentStateBefore.financials.current_loyalty_points_earned || 0),
    );

    const currentRedeemedPoints = Math.max(
      0,
      Number(currentStateBefore.financials.ledger_loyalty_points_redeemed || 0),
    );

    const nextEarnedPoints =
      sale.customer_id && loyaltyEnabled && earnAmount > 0 && earnPoints > 0
        ? Math.floor(nextNetGrandTotal / earnAmount) * earnPoints
        : 0;

    const loyaltyEarnedPointsAdjustment = Math.round(
      nextEarnedPoints - currentEarnedPoints,
    );

    /*
     * موجب = نقاط إضافية ستُستخدم.
     * سالب = نقاط مستخدمة سابقًا
     * ستعود للعميل.
     */
    const loyaltyRedeemedPointsAdjustment = Math.round(
      nextRedeemedPoints - currentRedeemedPoints,
    );

    /*
     * Earn +1 يزيد الرصيد.
     * Redeem +1 يخفض الرصيد.
     */
    const loyaltyBalanceAdjustment =
      loyaltyEarnedPointsAdjustment - loyaltyRedeemedPointsAdjustment;

    if (sale.customer_id && loyaltyBalanceAdjustment < 0) {
      const customerPointsRow = db
        .prepare(
          `
          SELECT points_balance
          FROM customers
          WHERE id = ?
          LIMIT 1
          `,
        )
        .get(sale.customer_id) as any;

      const currentPoints = Number(customerPointsRow?.points_balance || 0);

      if (currentPoints + loyaltyBalanceAdjustment < 0) {
        throw new Error('رصيد نقاط العميل غير كافٍ لإتمام الاستبدال');
      }
    }

    const differenceAmount = roundMoney(
      nextNetGrandTotal - currentStateBefore.financials.net_grand_total,
    );

    const paymentMethod = resolveCashAccount(
      input.payment_method?.trim() || sale.payment_method || 'store_cash',
    );

    let cashCollectionAmount = 0;
    let debtReductionAmount = 0;
    let cashRefundAmount = 0;

    if (differenceAmount > 0) {
      cashCollectionAmount = differenceAmount;
    }

    if (differenceAmount < 0) {
      const customerCredit = Math.abs(differenceAmount);

      const currentDebt = Math.max(0, Number(sale.remaining_amount || 0));

      debtReductionAmount = sale.customer_id
        ? Math.min(customerCredit, currentDebt)
        : 0;

      cashRefundAmount = roundMoney(customerCredit - debtReductionAmount);
    }

    if (cashCollectionAmount > 0 || cashRefundAmount > 0) {
      assertPaymentMethodChange(paymentMethod, [input.previous_account]);
    }

    const transferFee = resolveCustomerRefundFee({
      account: paymentMethod,
      amount: cashRefundAmount,
      override: input.transfer_fee,
      isAdmin: isSaleExchangeAdmin(userId),
    });

    const financialShift = resolveFinancialOperationShift(
      userId,
      [paymentMethod],
      'لا يمكن تسجيل استبدال بدون شفت مفتوح',
      cashCollectionAmount > 0 || cashRefundAmount > 0,
    );

    const openShift = financialShift ?? getAttributableOpenCashShift(userId);

    const businessDate = resolveFinancialBusinessDate(openShift?.id ?? null);

    const closedDay = db
      .prepare(
        `
        SELECT id
        FROM cash_day_closings
        WHERE business_date = ?
        LIMIT 1
        `,
      )
      .get(businessDate);

    if (closedDay) {
      throw new Error(`لا يمكن عمل استبدال لأن يوم ${businessDate} تم تقفيله`);
    }

    const exchangeResult = db
      .prepare(
        `
        INSERT INTO sale_exchanges (
          original_sale_id,
          user_id,
          shift_id,
          promotion_group_id,

          old_group_total,
          new_group_total,
          difference_amount,

          old_invoice_sub_total,
          new_invoice_sub_total,

          old_product_discount_value,
          new_product_discount_value,

          old_promotion_discount_value,
          new_promotion_discount_value,

          old_normal_discount_value,
          new_normal_discount_value,

          old_loyalty_discount_value,
          new_loyalty_discount_value,

          old_invoice_grand_total,
          new_invoice_grand_total,

          old_net_total,
          new_net_total,

          loyalty_earned_points_adjustment,
          loyalty_redeemed_points_adjustment,

          cash_collection_amount,
          debt_reduction_amount,
          cash_refund_amount,

          payment_method,
          reason,

          before_state_json,
          after_state_json,

          business_date
        )
        VALUES (
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?,
          ?
        )
        `,
      )
      .run(
        saleId,
        userId,
        openShift?.id ?? null,
        promotionGroupId,

        oldGroupTotal,
        newGroupTotal,
        differenceAmount,

        currentStateBefore.financials.current_sub_total,

        nextSubTotal,
        currentStateBefore.financials.current_product_discount_value,

        nextProductDiscount,
        currentStateBefore.financials.current_promotion_discount_value,

        nextPromotionDiscount,

        currentStateBefore.financials.current_normal_discount_value,

        nextNormalDiscount,

        currentStateBefore.financials.current_loyalty_discount_value,

        nextLoyaltyDiscount,

        currentStateBefore.financials.current_grand_total,

        nextGrandTotal,

        currentStateBefore.financials.net_grand_total,

        nextNetGrandTotal,

        loyaltyEarnedPointsAdjustment,

        loyaltyRedeemedPointsAdjustment,

        cashCollectionAmount,
        debtReductionAmount,
        cashRefundAmount,

        paymentMethod,

        input.reason?.trim() || null,

        JSON.stringify(beforeState),

        JSON.stringify(afterState),

        businessDate,
      );

    const exchangeId = Number(exchangeResult.lastInsertRowid);

    // Store the explicit grant separately from the signed change in the
    // invoice's accumulated exchange discount; cancellation reverses both.
    db.prepare(
      `UPDATE sale_exchanges
         SET discount_type = ?, discount_input = ?,
             exchange_discount_value = ?, exchange_discount_delta = ?
         WHERE id = ?`,
    ).run(
      discountType,
      discountInput,
      exchangeDiscount.appliedDiscount,
      exchangeDiscount.discountDelta,
      exchangeId,
    );

    const exchangeCode = `EXC-${String(exchangeId).padStart(5, '0')}`;

    if (cashCollectionAmount > 0) {
      createCashMovement({
        type: 'sale_exchange',
        direction: 'in',
        amount: cashCollectionAmount,
        payment_method: paymentMethod,
        reference_id: exchangeId,
        reference_type: 'sale_exchange',
        notes: `تحصيل فرق استبدال ${exchangeCode} ` + `لفاتورة رقم ${saleId}`,
        created_by: userId,
        business_date: businessDate,
        shift_id: openShift?.id ?? null,
      });
    }

    if (cashRefundAmount > 0) {
      const refundMovement = createCashMovement({
        type: 'sale_exchange',
        direction: 'out',
        amount: cashRefundAmount,
        payment_method: paymentMethod,
        reference_id: exchangeId,
        reference_type: 'sale_exchange',
        notes: `رد فرق استبدال ${exchangeCode} ` + `لفاتورة رقم ${saleId}`,
        created_by: userId,
        business_date: businessDate,
        shift_id: openShift?.id ?? null,
      });

      recordCustomerRefundFee({
        kind: 'sale_exchange',
        sourceId: exchangeId,
        movementId: Number(refundMovement.lastInsertRowid),
        amount: cashRefundAmount,
        fee: transferFee,
        account: paymentMethod,
        actorId: userId,
        businessDate,
        shiftId: openShift?.id ?? null,
      });
    }

    if (sale.customer_id && debtReductionAmount > 0) {
      const newRemainingAmount = Math.max(
        0,
        Number(sale.remaining_amount || 0) - debtReductionAmount,
      );

      const newPaymentStatus =
        newRemainingAmount <= 0
          ? 'paid'
          : Number(sale.paid || 0) > 0
            ? 'partial'
            : 'unpaid';

      db.prepare(
        `
        UPDATE sales
        SET
          remaining_amount = ?,
          payment_status = ?
        WHERE id = ?
        `,
      ).run(newRemainingAmount, newPaymentStatus, saleId);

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
      ).run(debtReductionAmount, sale.customer_id);

      db.prepare(
        `
        INSERT INTO customer_payments (
          customer_id,
          sale_id,
          amount,
          payment_method,
          notes
        )
        VALUES (?, ?, ?, ?, ?)
        `,
      ).run(
        sale.customer_id,
        saleId,
        debtReductionAmount,
        paymentMethod,
        `تسوية مديونية بسبب استبدال ${exchangeCode}`,
      );
    }

    /*
     * أولًا نرجع كل القطع القديمة
     * للمخزون بنفس Cost Snapshot
     * الذي خرجت به من البيع.
     */
    for (const oldUnit of selectedUnits) {
      const rawOldUnitCost = oldUnit.current_unit_cost;

      const oldUnitCost =
        rawOldUnitCost === null || rawOldUnitCost === undefined
          ? getInventoryCostState(db, Number(oldUnit.current_variant_id))
              .average_cost
          : Number(rawOldUnitCost);

      const oldCostValue = roundCost(
        Number(
          oldUnit.current_cost_value ??
            oldUnit.current_unit_cost ??
            oldUnitCost,
        ),
      );

      receiveStockAtCost(db, {
        variant_id: Number(oldUnit.current_variant_id),

        quantity: 1,

        unit_cost: oldUnitCost,
        cost_value: oldCostValue,
        reference_id: exchangeId,

        reference_type: 'sale_exchange',
        created_by: userId,
        notes: `إرجاع صنف قديم بسبب استبدال ${exchangeCode}`,
      });
    }

    /*
     * بعد رد القديم نحسب تكلفة
     * البديل من متوسطه الحالي لحظة
     * خروجه فعلًا.
     */
    const replacementCostByUnitId = new Map<
      number,
      {
        unitCost: number;
        costValue: number;
      }
    >();

    for (const oldUnit of selectedUnits) {
      const replacement = replacementMap.get(oldUnit.id);

      if (!replacement) {
        throw new Error('تعذر تجهيز الصنف البديل');
      }

      const issued = issueStockAtAverageCost(db, {
        variant_id: replacement.variant_id,

        quantity: 1,

        reference_id: exchangeId,

        reference_type: 'sale_exchange',
        created_by: userId,
        notes: `صرف صنف بديل بسبب استبدال ${exchangeCode}`,
      });

      replacementCostByUnitId.set(oldUnit.id, {
        unitCost: roundCost(Number(issued.unit_cost || 0)),

        costValue: roundCost(Number(issued.cost_value || 0)),
      });
    }

    const insertExchangeItem = db.prepare(
      `
        INSERT INTO sale_exchange_items (
          exchange_id,
          promotion_unit_id,

          old_variant_id,
          new_variant_id,

          old_unit_price,
          new_unit_price,
          old_list_unit_price,
          new_list_unit_price,
          old_unit_cost,
          new_unit_cost,
          old_cost_value,
          new_cost_value,

          old_is_gift,
          new_is_gift,

          quantity
        )
        VALUES (
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?,
          1
        )
        `,
    );

    const updateCurrentUnit = db.prepare(
      `
        UPDATE sale_promotion_units
        SET
          current_variant_id = ?,

          current_unit_price = ?,

          current_list_unit_price = ?,
          current_promotion_discount_value = ?,
          current_unit_cost = ?,
          current_cost_value = ?,
          updated_at =
            CURRENT_TIMESTAMP

        WHERE id = ?
          AND sale_id = ?
        `,
    );

    const afterById = new Map(afterState.map((unit) => [unit.id, unit]));

    for (let index = 0; index < selectedUnits.length; index += 1) {
      const oldUnit = selectedUnits[index];

      const replacement = replacementMap.get(oldUnit.id);

      if (!replacement) {
        throw new Error('تعذر تجهيز الصنف البديل');
      }

      const newUnit = afterById.get(oldUnit.id);

      if (!newUnit) {
        throw new Error('تعذر إعادة حساب العرض');
      }

      const replacementCost = replacementCostByUnitId.get(oldUnit.id);

      if (!replacementCost) {
        throw new Error('تعذر حفظ تكلفة الصنف البديل');
      }

      const replacementUnitCost = replacementCost.unitCost;

      const replacementCostValue = replacementCost.costValue;

      newUnit.current_unit_cost = replacementUnitCost;
      newUnit.current_cost_value = replacementCostValue;

      insertExchangeItem.run(
        exchangeId,
        oldUnit.id,

        oldUnit.current_variant_id,
        replacement.variant_id,

        oldUnit.current_unit_price,
        replacement.sell_price,
        Math.max(
          Number(oldUnit.current_unit_price || 0),

          Number(
            oldUnit.current_list_unit_price ?? oldUnit.current_unit_price ?? 0,
          ),
        ),

        Math.max(
          Number(replacement.sell_price || 0),

          Number(replacement.list_unit_price ?? replacement.sell_price ?? 0),
        ),
        Number(oldUnit.current_unit_cost || 0),

        replacementUnitCost,
        roundCost(
          Number(oldUnit.current_cost_value ?? oldUnit.current_unit_cost ?? 0),
        ),

        replacementCostValue,
        oldUnit.current_is_gift,
        newUnit.current_is_gift,
      );

      db.prepare(
        `UPDATE sale_exchange_items
           SET old_exchange_discount_value = ?, new_exchange_discount_value = ?
           WHERE exchange_id = ? AND promotion_unit_id = ?`,
      ).run(
        Number(oldUnit.current_exchange_discount_value || 0),
        Number(newUnit.current_exchange_discount_value || 0),
        exchangeId,
        oldUnit.id,
      );

      updateCurrentUnit.run(
        replacement.variant_id,

        replacement.sell_price,
        Math.max(
          Number(replacement.sell_price || 0),

          Number(replacement.list_unit_price ?? replacement.sell_price ?? 0),
        ),
        newUnit.current_promotion_discount_value ?? null,
        replacementUnitCost,
        replacementCostValue,
        oldUnit.id,
        saleId,
      );
    }

    /*
     * الـafter_state الأولي اتكتب قبل
     * تنفيذ حركة المخزون.
     *
     * نحفظ الآن Cost Snapshot الفعلي
     * للبدائل بعد حساب المتوسط.
     */
    db.prepare(
      `
      UPDATE sale_exchanges

      SET after_state_json = ?

      WHERE id = ?
      `,
    ).run(JSON.stringify(afterState), exchangeId);

    const updateGiftState = db.prepare(
      `
      UPDATE sale_promotion_units
      SET
        current_is_gift = ?,
        current_exchange_discount_value = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND sale_id = ?
      `,
    );

    for (const unit of afterState) {
      updateGiftState.run(
        unit.current_is_gift,
        Number(unit.current_exchange_discount_value || 0),
        unit.id,
        saleId,
      );
    }

    if (sale.customer_id) {
      syncCustomerTotalSpent(Number(sale.customer_id));
    }

    if (sale.customer_id && loyaltyBalanceAdjustment !== 0) {
      db.prepare(
        `
        UPDATE customers
        SET
          points_balance =
            IFNULL(
              points_balance,
              0
            ) + ?,

          updated_at =
            CURRENT_TIMESTAMP

        WHERE id = ?
        `,
      ).run(loyaltyBalanceAdjustment, sale.customer_id);
    }

    if (sale.customer_id && loyaltyEarnedPointsAdjustment !== 0) {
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
        VALUES (
          ?, ?,
          'adjust',
          ?, ?, ?
        )
        `,
      ).run(
        sale.customer_id,

        saleId,

        loyaltyEarnedPointsAdjustment,

        Math.abs(differenceAmount),

        `تعديل نقاط مكتسبة بسبب استبدال ${exchangeCode}`,
      );
    }

    if (sale.customer_id && loyaltyRedeemedPointsAdjustment !== 0) {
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
        VALUES (
          ?, ?,
          'adjust',
          ?, ?, ?
        )
        `,
      ).run(
        sale.customer_id,

        saleId,

        -loyaltyRedeemedPointsAdjustment,

        Math.abs(differenceAmount),

        loyaltyRedeemedPointsAdjustment > 0
          ? `استخدام نقاط إضافية بسبب استبدال ${exchangeCode}`
          : `إرجاع نقاط مستخدمة بسبب استبدال ${exchangeCode}`,
      );
    }

    return {
      success: true,

      exchangeId,
      exchangeCode,

      original_sale_id: saleId,
      promotion_group_id: promotionGroupId,

      old_group_total: oldGroupTotal,
      new_group_total: newGroupTotal,

      loyalty_earned_points_adjustment: loyaltyEarnedPointsAdjustment,

      loyalty_redeemed_points_adjustment: loyaltyRedeemedPointsAdjustment,

      loyalty_balance_adjustment: loyaltyBalanceAdjustment,

      difference_amount: differenceAmount,
      discount_type: discountType,
      discount_input: discountInput,
      exchange_discount_value: exchangeDiscount.appliedDiscount,
      exchange_discount_delta: exchangeDiscount.discountDelta,
      discount_limit_override_approved_by: discountLimitOverridden
        ? input.discount_limit_override_approved_by
        : null,

      amount_to_collect: cashCollectionAmount,

      amount_to_refund: cashRefundAmount,

      transfer_fee: transferFee,

      debt_reduction_amount: debtReductionAmount,

      payment_method: paymentMethod,
      shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}

export function getSaleExchangeCancellationAccess(
  exchangeIdInput: number,
  actorId?: number | null,
) {
  const db = getDb();

  const exchangeId = Number(exchangeIdInput);

  if (!exchangeId) {
    throw new Error('رقم الاستبدال غير صحيح');
  }

  const row = db
    .prepare(
      `
      SELECT
        id,
        user_id,
        shift_id,

        CASE
          WHEN
            user_id = ?

            AND
              datetime(created_at)
              BETWEEN
                datetime(
                  'now',
                  '-24 hours'
                )

                AND datetime('now')

          THEN 0
          ELSE 1
        END AS requires_admin_password

      FROM sale_exchanges

      WHERE id = ?

      LIMIT 1
      `,
    )
    .get(Number(actorId || 0), exchangeId) as
    | {
        id: number;
        user_id: number | null;
        shift_id: number | null;
        requires_admin_password: number;
      }
    | undefined;

  if (!row) {
    throw new Error('عملية الاستبدال غير موجودة');
  }

  return {
    exchange_id: Number(row.id),

    user_id: row.user_id == null ? null : Number(row.user_id),

    shift_id: row.shift_id == null ? null : Number(row.shift_id),

    requires_admin_password: Number(row.requires_admin_password || 0) === 1,
  };
}

// ERP_EXCHANGE_HISTORY_OFFERS_V13: READ-ONLY historical display values for exchange items.
function exchangeHistoryStateMap(raw: unknown): Map<number, any> {
  try {
    const data: unknown = JSON.parse(String(raw || '[]'));
    if (!Array.isArray(data)) return new Map();
    return new Map(
      data
        .filter(
          (unit: any) =>
            Number.isInteger(Number(unit?.id)) && Number(unit.id) > 0,
        )
        .map((unit: any) => [Number(unit.id), unit]),
    );
  } catch {
    return new Map();
  }
}

function exchangeHistoryOfferUnitPrice(
  snapshot: any | undefined,
  savedPrice: unknown,
  legacyDiscountShare: number | null,
): number | null {
  if (!snapshot) return null;
  const price = Number(savedPrice);
  if (!Number.isFinite(price) || price < 0) return null;
  if (Number(snapshot.current_is_gift || 0) === 1) return 0;
  const discountInput =
    snapshot.current_promotion_discount_value ?? legacyDiscountShare;
  if (discountInput == null) return null;
  const discount = Number(discountInput);
  if (!Number.isFinite(discount) || discount <= 0) return null;
  return Math.max(0, roundMoney(price - discount));
}

export function listSaleExchanges(input?: ListSaleExchangesInput) {
  const db = getDb();

  const search = input?.search?.trim() || '';

  const status = input?.status || 'all';
  const paymentMethod = String(input?.payment_method || '').trim();
  const actorId = Number(input?.actor_id || 0);

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);

  const offset = Math.max(Number(input?.offset || 0), 0);

  const where: string[] = [];

  const params: any[] = [];

  const invoiceNumberMatch = search.match(/^#\s*(\d+)$/);

  const exchangeCodeMatch = search.match(/^EXC-\s*(\d+)$/i);

  if (invoiceNumberMatch) {
    where.push('se.original_sale_id = ?');

    params.push(Number(invoiceNumberMatch[1]));
  } else if (exchangeCodeMatch) {
    where.push('se.id = ?');

    params.push(Number(exchangeCodeMatch[1]));
  } else if (search) {
    const q = `%${search}%`;

    where.push(`
      (
        CAST(
          se.id AS TEXT
        ) LIKE ?

        OR CAST(
          se.original_sale_id
          AS TEXT
        ) LIKE ?

        OR IFNULL(
          c.name,
          ''
        ) LIKE ?

        OR IFNULL(
          c.phone,
          ''
        ) LIKE ?

        OR IFNULL(
          u.name,
          ''
        ) LIKE ?

        OR IFNULL(
          se.reason,
          ''
        ) LIKE ?
      )
    `);

    params.push(q, q, q, q, q, q);
  }

  appendOperationDateFilters(where, params, 'se', input);

  if (status === 'active') {
    where.push(`se.cancelled_at IS NULL`);
  }

  if (status === 'cancelled') {
    where.push(`se.cancelled_at IS NOT NULL`);
  }

  if (paymentMethod) {
    const paymentAccount = resolveCashAccount(paymentMethod);

    where.push(`
      (
        IFNULL(se.cash_collection_amount, 0) > 0
        OR IFNULL(se.cash_refund_amount, 0) > 0
      )

      AND se.payment_method = ?
    `);

    params.push(paymentAccount);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        se.*,

        EXISTS (
          SELECT 1 FROM sale_exchanges previous
          WHERE previous.replacement_exchange_id = se.id
        ) AS is_replacement,

        ${operationAccountingDateSql('se')} AS accounting_date,

        s.customer_id,

        c.name
          AS customer_name,

        c.phone
          AS customer_phone,

        u.name
          AS cashier_name,

        cu.name
          AS cancelled_by_name,

        COUNT(
          sei.id
        )
          AS items_count,

        IFNULL(
          SUM(
            sei.quantity
          ),
          0
        )
          AS total_quantity,

        CASE
          WHEN
            se.user_id = ?

            AND
              datetime(
                se.created_at
              )
              BETWEEN
                datetime(
                  'now',
                  '-24 hours'
                )

                AND datetime(
                  'now'
                )

          THEN 0
          ELSE 1
        END
          AS requires_admin_password,

        CASE
          WHEN
            se.cancelled_at
            IS NULL

            AND
              se.id = (
                SELECT
                  se2.id

                FROM
                  sale_exchanges
                  se2

                WHERE
                  se2.original_sale_id =
                    se.original_sale_id

                  AND
                    se2.cancelled_at
                    IS NULL

                ORDER BY
                  se2.id DESC

                LIMIT 1
              )

          THEN 1
          ELSE 0
        END
          AS is_latest_active,

        CASE
          WHEN EXISTS (
            SELECT 1
            FROM sale_promotion_units spu
            WHERE spu.sale_id = se.original_sale_id
              AND spu.promotion_group_id = se.promotion_group_id
              AND spu.is_returned = 1
          )
          THEN 1
          ELSE 0
        END AS has_later_active_return

      FROM sale_exchanges se

      JOIN sales s
        ON
          s.id =
            se.original_sale_id

      LEFT JOIN customers c
        ON
          c.id =
            s.customer_id

      LEFT JOIN users u
        ON
          u.id =
            se.user_id

      LEFT JOIN users cu
        ON
          cu.id =
            se.cancelled_by

      LEFT JOIN
        sale_exchange_items
        sei
        ON
          sei.exchange_id =
            se.id

      ${whereSql}

      GROUP BY se.id

      ORDER BY
        se.id DESC

      LIMIT ?
      OFFSET ?
      `,
    )
    .all(actorId, ...params, limit, offset) as any[];

  const getItems = db.prepare(
    `
      SELECT
        sei.*,

        old_product.name
          AS old_product_name,

        old_variant.barcode
          AS old_barcode,

        old_variant.size
          AS old_size,

        old_variant.color
          AS old_color,

        new_product.name
          AS new_product_name,

        new_variant.barcode
          AS new_barcode,

        new_variant.size
          AS new_size,

        new_variant.color
          AS new_color

      FROM sale_exchange_items sei

      JOIN product_variants
        old_variant
        ON
          old_variant.id =
            sei.old_variant_id

      JOIN products
        old_product
        ON
          old_product.id =
            old_variant.product_id

      JOIN product_variants
        new_variant
        ON
          new_variant.id =
            sei.new_variant_id

      JOIN products
        new_product
        ON
          new_product.id =
            new_variant.product_id

      WHERE
        sei.exchange_id = ?

      ORDER BY
        sei.id ASC
      `,
  );

  // ERP_EXCHANGE_HISTORY_OFFERS_V13: legacy read-only allocation, only when saved discount is NULL.
  const historicalRegularPromotionShare = db.prepare(`
    SELECT CASE
      WHEN COALESCE(si.quantity, 0) > 0
      THEN COALESCE(si.promotion_discount_value, 0) / si.quantity
      ELSE NULL END AS discount_share
    FROM sale_promotion_units spu
    LEFT JOIN sale_items si ON si.id = spu.original_sale_item_id
    WHERE spu.id = ? LIMIT 1
  `);

  const restrictToOwnShift = actorId > 0 && !isSaleExchangeAdmin(actorId);

  const cashierShift = restrictToOwnShift
    ? getAttributableOpenCashShift(actorId)
    : null;

  const mappedRows = rows.map((row: any) => {
    const historicBefore = exchangeHistoryStateMap(row.before_state_json);
    const historicAfter = exchangeHistoryStateMap(row.after_state_json);
    const isRegularExchange = String(row.promotion_group_id || '').startsWith(
      'regular:',
    );
    let cancelBlockReason: string | null = null;

    if (row.cancelled_at) {
      cancelBlockReason = 'عملية الاستبدال ملغاة بالفعل';
    } else if (Number(row.is_latest_active || 0) !== 1) {
      cancelBlockReason = 'يجب إلغاء آخر عملية استبدال أولًا';
    } else if (Number(row.has_later_active_return || 0) === 1) {
      cancelBlockReason = 'يجب إلغاء المرتجع الأحدث أولًا';
    } else if (
      restrictToOwnShift &&
      (!cashierShift || Number(row.shift_id || 0) !== Number(cashierShift.id))
    ) {
      cancelBlockReason =
        'لا يمكن إلغاء الاستبدال إلا داخل نفس الشفت الذي تم فيه';
    }

    return {
      ...row,

      code: `EXC-${String(row.id).padStart(5, '0')}`,

      transfer_fee: getCustomerRefundFee('sale_exchange', Number(row.id)),

      can_cancel: cancelBlockReason === null,

      cancel_block_reason: cancelBlockReason,

      items: (getItems.all(row.id) as any[]).map((item: any) => {
        const unitId = Number(item.promotion_unit_id);
        const before = historicBefore.get(unitId);
        const after = historicAfter.get(unitId);
        let legacyShare: number | null = null;
        if (
          isRegularExchange &&
          before &&
          before.current_promotion_discount_value == null
        ) {
          const saved = historicalRegularPromotionShare.get(unitId) as
            { discount_share: number | null } | undefined;
          if (
            saved?.discount_share != null &&
            Number.isFinite(Number(saved.discount_share))
          ) {
            legacyShare = Number(saved.discount_share);
          }
        }
        return {
          ...item,
          old_offer_unit_price: exchangeHistoryOfferUnitPrice(
            before,
            item.old_unit_price,
            legacyShare,
          ),
          new_offer_unit_price: exchangeHistoryOfferUnitPrice(
            after,
            item.new_unit_price,
            null,
          ),
        };
      }),
    };
  });

  const totalRow = db
    .prepare(
      `
      SELECT
        COUNT(*) AS total

      FROM sale_exchanges se

      JOIN sales s
        ON
          s.id =
            se.original_sale_id

      LEFT JOIN customers c
        ON
          c.id =
            s.customer_id

      LEFT JOIN users u
        ON
          u.id =
            se.user_id

      ${whereSql}
      `,
    )
    .get(...params) as {
    total: number;
  };

  return {
    rows: mappedRows,

    total: Number(totalRow.total || 0),

    limit,

    offset,
  };
}

export function cancelSaleExchange(input: CancelSaleExchangeInput) {
  const db = getDb();

  const exchangeId = Number(input.exchange_id);

  if (!exchangeId) {
    throw new Error('رقم الاستبدال غير صحيح');
  }

  const reason = input.reason?.trim() || 'إلغاء عملية استبدال';

  const exchangeCode = `EXC-${String(exchangeId).padStart(5, '0')}`;

  const actorId = Number(input.actor_id || 0);

  const isAdmin = isSaleExchangeAdmin(actorId);

  const tx = db.transaction(() => {
    const exchange = db
      .prepare(
        `
          SELECT
            se.*,

            s.customer_id,

            s.paid,

            s.remaining_amount,

            s.payment_status,

            s.cancelled_at
              AS sale_cancelled_at

          FROM sale_exchanges se

          JOIN sales s
            ON
              s.id =
                se.original_sale_id

          WHERE
            se.id = ?

          LIMIT 1
          `,
      )
      .get(exchangeId) as any;

    if (!exchange) {
      throw new Error('عملية الاستبدال غير موجودة');
    }

    if (exchange.cancelled_at) {
      throw new Error('عملية الاستبدال ملغاة بالفعل');
    }

    const exchangeShiftId = Number(exchange.shift_id || 0);

    /*
     * الكاشير لا يلغي الاستبدال
     * إلا داخل نفس شفته.
     *
     * الأدمن له Override.
     */
    if (!isAdmin) {
      const currentShift = getOpenCashShift();

      if (
        exchangeShiftId <= 0 ||
        !currentShift ||
        Number(currentShift.id) !== exchangeShiftId
      ) {
        throw new Error(
          'لا يمكن إلغاء الاستبدال إلا داخل نفس الشفت الذي تم فيه',
        );
      }
    }

    if (exchange.sale_cancelled_at) {
      throw new Error('لا يمكن إلغاء الاستبدال لأن الفاتورة الأصلية ملغاة');
    }

    const saleId = Number(exchange.original_sale_id);

    const latestActive = db
      .prepare(
        `
          SELECT id

          FROM sale_exchanges

          WHERE
            original_sale_id = ?

            AND
              cancelled_at
              IS NULL

          ORDER BY id DESC

          LIMIT 1
          `,
      )
      .get(saleId) as
      | {
          id: number;
        }
      | undefined;

    if (Number(latestActive?.id || 0) !== exchangeId) {
      throw new Error('يجب إلغاء آخر عملية استبدال أولًا');
    }

    const beforeState = parseExchangeStateJson(
      exchange.before_state_json,

      'الحالة قبل الاستبدال',
    );

    const afterState = parseExchangeStateJson(
      exchange.after_state_json,

      'الحالة بعد الاستبدال',
    );

    if (beforeState.length !== afterState.length) {
      throw new Error('بيانات الاستبدال التاريخية غير متطابقة');
    }

    const beforeIds = new Set(beforeState.map((unit) => unit.id));

    if (afterState.some((unit) => !beforeIds.has(unit.id))) {
      throw new Error('بيانات الاستبدال التاريخية غير متطابقة');
    }

    const items = db
      .prepare(
        `
          SELECT *

          FROM
            sale_exchange_items

          WHERE
            exchange_id = ?

          ORDER BY id ASC
          `,
      )
      .all(exchangeId) as any[];

    if (items.length === 0) {
      throw new Error('لا توجد أصناف داخل عملية الاستبدال');
    }

    const getUnit = db.prepare(
      `
          SELECT *

          FROM
            sale_promotion_units

          WHERE
            id = ?

            AND
              sale_id = ?

          LIMIT 1
          `,
    );

    const currentUnits = new Map<number, any>();

    for (const expected of afterState) {
      const current = getUnit.get(expected.id, saleId) as any;

      if (!current) {
        throw new Error('تعذر العثور على حالة العرض الحالية');
      }

      if (Number(current.is_returned || 0) === 1) {
        throw new Error('يجب إلغاء المرتجع الأحدث أولًا');
      }

      const sameVariant =
        Number(current.current_variant_id) ===
        Number(expected.current_variant_id);

      const samePrice =
        Math.abs(
          Number(current.current_unit_price || 0) -
            Number(expected.current_unit_price || 0),
        ) < 0.01;

      const sameListPrice =
        Math.abs(
          Number(
            current.current_list_unit_price ?? current.current_unit_price ?? 0,
          ) -
            Number(
              expected.current_list_unit_price ??
                expected.current_unit_price ??
                0,
            ),
        ) < 0.01;

      const currentPromotionDiscount =
        current.current_promotion_discount_value === null ||
        current.current_promotion_discount_value === undefined
          ? null
          : Number(current.current_promotion_discount_value);

      const expectedPromotionDiscount =
        expected.current_promotion_discount_value;

      const samePromotionDiscount =
        currentPromotionDiscount === null
          ? expectedPromotionDiscount === null
          : expectedPromotionDiscount !== null &&
            Math.abs(currentPromotionDiscount - expectedPromotionDiscount) <
              0.01;

      const sameGift =
        Number(current.current_is_gift || 0) ===
        Number(expected.current_is_gift || 0);

      if (
        !sameVariant ||
        !samePrice ||
        !sameListPrice ||
        !samePromotionDiscount ||
        !sameGift
      ) {
        throw new Error(
          'حالة العرض تغيرت بعد هذه العملية ولا يمكن إلغاؤها مباشرة',
        );
      }

      currentUnits.set(expected.id, current);
    }

    const outgoingOld = new Map<number, number>();

    const incomingNew = new Map<number, number>();

    for (const item of items) {
      const qty = Math.max(0, Number(item.quantity || 0));

      const oldVariantId = Number(item.old_variant_id);

      const newVariantId = Number(item.new_variant_id);

      outgoingOld.set(
        oldVariantId,

        Number(outgoingOld.get(oldVariantId) || 0) + qty,
      );

      incomingNew.set(
        newVariantId,

        Number(incomingNew.get(newVariantId) || 0) + qty,
      );
    }

    for (const [variantId, requiredQty] of outgoingOld.entries()) {
      const available = getCurrentStock(db, variantId);

      const incoming = Number(incomingNew.get(variantId) || 0);

      if (available + incoming < requiredQty) {
        throw new Error(
          `لا يمكن إلغاء الاستبدال لأن مخزون الصنف السابق غير كافٍ. المتاح: ${available}`,
        );
      }
    }

    const loyaltyBeforeCancellation = getSaleCurrentState(saleId);

    const paymentMethod = resolveCashAccount(
      exchange.payment_method || 'store_cash',
    );

    const cashCollectionAmount = Math.max(
      0,
      Number(exchange.cash_collection_amount || 0),
    );

    const cashRefundAmount = Math.max(
      0,
      Number(exchange.cash_refund_amount || 0),
    );

    const debtReductionAmount = Math.max(
      0,
      Number(exchange.debt_reduction_amount || 0),
    );

    const financialShift =
      cashCollectionAmount > 0 || cashRefundAmount > 0
        ? resolveFinancialOperationShift(
            Number(input.actor_id || 0),
            [paymentMethod],
            'لا يمكن إلغاء استبدال بدون شفت مفتوح',
          )
        : null;

    const openShift = financialShift ?? getAttributableOpenCashShift(actorId);

    const cancelBusinessDate = resolveFinancialBusinessDate(
      openShift?.id ?? null,
    );

    const transferFee = resolveCustomerRefundFee({
      account: paymentMethod,
      amount: cashCollectionAmount,
      override: input.charge_transfer_fee === true ? undefined : 0,
      isAdmin,
    });

    if (cashCollectionAmount > 0) {
      const refundMovement = createCashMovement({
        type: 'sale_exchange',

        direction: 'out',

        amount: cashCollectionAmount,

        payment_method: paymentMethod,

        reference_id: exchangeId,

        reference_type: 'sale_exchange_cancel',
        shift_id: openShift?.id ?? null,
        notes: `رد تحصيل بسبب إلغاء ${exchangeCode}`,

        created_by: input.actor_id ?? null,

        business_date: cancelBusinessDate,
      });

      recordCustomerRefundFee({
        kind: 'sale_exchange_cancel',
        sourceId: exchangeId,
        movementId: Number(refundMovement.lastInsertRowid),
        amount: cashCollectionAmount,
        fee: transferFee,
        account: paymentMethod,
        actorId,
        businessDate: cancelBusinessDate,
        shiftId: openShift?.id ?? null,
      });
    }

    /*
     * الاستبدال الأصلي رد كاش
     * للعميل.
     *
     * الإلغاء = استرداد المبلغ
     * من العميل.
     */
    if (cashRefundAmount > 0) {
      createCashMovement({
        type: 'sale_exchange',

        direction: 'in',

        amount: cashRefundAmount,

        payment_method: paymentMethod,

        reference_id: exchangeId,

        reference_type: 'sale_exchange_cancel',
        shift_id: openShift?.id ?? null,
        notes: `استرداد رد فرق بسبب إلغاء ${exchangeCode}`,

        created_by: input.actor_id ?? null,

        business_date: cancelBusinessDate,
      });
    }

    const transferFeeRefunded =
      input.refund_transfer_fee === true &&
      refundCustomerRefundFee({
        kind: 'sale_exchange',
        sourceId: exchangeId,
        actorId,
        reason,
      });

    /*
     * الإلغاء يعكس الاستبدال حرفيًا:
     *
     * 1) البديل يرجع بنفس التكلفة
     *    التي خرج بها.
     *
     * 2) الصنف القديم يخرج بنفس
     *    التكلفة التي دخل بها أثناء
     *    الاستبدال.
     */

    for (const item of items) {
      const rawNewCost = item.new_unit_cost;

      const newUnitCost =
        rawNewCost === null || rawNewCost === undefined
          ? getInventoryCostState(db, Number(item.new_variant_id)).average_cost
          : Number(rawNewCost);

      receiveStockAtCost(db, {
        variant_id: Number(item.new_variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: newUnitCost,
        cost_value: roundCost(
          Number(
            item.new_cost_value ?? newUnitCost * Number(item.quantity || 0),
          ),
        ),
        reference_id: exchangeId,

        reference_type: 'sale_exchange_cancel',
        created_by: input.actor_id ?? null,
        notes: `إرجاع الصنف البديل بسبب إلغاء ${exchangeCode}`,
      });
    }

    for (const item of items) {
      const rawOldCost = item.old_unit_cost;

      const oldUnitCost =
        rawOldCost === null || rawOldCost === undefined
          ? getInventoryCostState(db, Number(item.old_variant_id)).average_cost
          : Number(rawOldCost);

      issueStockForCostReversal(db, {
        business_date: cancelBusinessDate,

        variant_id: Number(item.old_variant_id),

        quantity: Number(item.quantity || 0),

        unit_cost: oldUnitCost,
        cost_value: roundCost(
          Number(
            item.old_cost_value ?? oldUnitCost * Number(item.quantity || 0),
          ),
        ),
        reference_id: exchangeId,

        reference_type: 'sale_exchange_cancel',
        created_by: input.actor_id ?? null,
        notes: `إعادة صرف الصنف السابق بسبب إلغاء ${exchangeCode}`,
      });
    }

    const itemByUnit = new Map<number, any>(
      items.map((item) => [Number(item.promotion_unit_id), item]),
    );

    const restoreUnit = db.prepare(
      `
          UPDATE
            sale_promotion_units

          SET
            current_variant_id = ?,

            current_unit_price = ?,
            current_list_unit_price = ?,
            current_promotion_discount_value = ?,
            current_exchange_discount_value = ?,
            current_unit_cost = ?,
            current_cost_value = ?,
            current_is_gift = ?,

            updated_at =
              CURRENT_TIMESTAMP

          WHERE
            id = ?

            AND sale_id = ?
          `,
    );

    for (const before of beforeState) {
      const current = currentUnits.get(before.id);

      const exchangeItem = itemByUnit.get(before.id);

      const restoredCost =
        before.current_unit_cost !== null
          ? Number(before.current_unit_cost)
          : Number(
              exchangeItem?.old_unit_cost ?? current?.current_unit_cost ?? 0,
            );

      const restoredCostValue = roundCost(
        Number(
          before.current_cost_value ??
            exchangeItem?.old_cost_value ??
            restoredCost,
        ),
      );

      restoreUnit.run(
        before.current_variant_id,

        before.current_unit_price,
        before.current_list_unit_price ?? before.current_unit_price,
        before.current_promotion_discount_value,
        Number(before.current_exchange_discount_value || 0),
        restoredCost,
        restoredCostValue,
        before.current_is_gift,

        before.id,

        saleId,
      );
    }

    /*
     * العملية داخل Transaction.
     * نعلّم الاستبدال ملغيًا قبل إعادة
     * حساب الحالة المالية ونقاط الولاء،
     * حتى يعود نصيب الخصم الأصلي.
     */
    db.prepare(
      `
        UPDATE sale_exchanges
        SET
          cancelled_at = CURRENT_TIMESTAMP,
          cancelled_by = ?,
          cancelled_shift_id = ?,
          cancelled_outside_shift = ?,
          cancel_reason = ?
        WHERE id = ?
      `,
    ).run(
      input.actor_id ?? null,
      openShift?.id ?? null,
      openShift ? 0 : 1,
      reason,
      exchangeId,
    );

    const loyaltyAfterCancellation = getSaleCurrentState(saleId);

    const beforeEarned = Number(
      loyaltyBeforeCancellation.financials.current_loyalty_points_earned || 0,
    );

    const targetEarned = calculateSaleEarnedPoints(
      loyaltyAfterCancellation,
      loyaltyAfterCancellation.financials.net_grand_total,
      beforeEarned - Number(exchange.loyalty_earned_points_adjustment || 0),
    );

    const earnedAdjustment = Math.round(beforeEarned - targetEarned);

    const redeemedAdjustment = Number(
      exchange.loyalty_redeemed_points_adjustment || 0,
    );

    const reverseLoyaltyBalanceAdjustment =
      -earnedAdjustment + redeemedAdjustment;

    if (exchange.customer_id && reverseLoyaltyBalanceAdjustment < 0) {
      const customer = db
        .prepare('SELECT points_balance FROM customers WHERE id = ? LIMIT 1')
        .get(Number(exchange.customer_id)) as
        { points_balance: number } | undefined;

      if (
        Number(customer?.points_balance || 0) +
          reverseLoyaltyBalanceAdjustment <
        0
      ) {
        throw new Error(
          'لا يمكن إلغاء الاستبدال لأن نقاطه تم استخدامها بالفعل',
        );
      }
    }

    if (exchange.customer_id && debtReductionAmount > 0) {
      const newRemaining = roundMoney(
        Math.max(
          0,
          Number(exchange.remaining_amount || 0) + debtReductionAmount,
        ),
      );

      const paidAmount = Math.max(0, Number(exchange.paid || 0));

      const newStatus =
        newRemaining <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';

      db.prepare(
        `
          UPDATE sales

          SET
            remaining_amount = ?,

            payment_status = ?

          WHERE id = ?
          `,
      ).run(
        newRemaining,

        newStatus,

        saleId,
      );

      db.prepare(
        `
          UPDATE customers

          SET
            balance =
              IFNULL(
                balance,
                0
              ) + ?,

            updated_at =
              CURRENT_TIMESTAMP

          WHERE id = ?
          `,
      ).run(
        debtReductionAmount,

        Number(exchange.customer_id),
      );

      /*
       * دي حركة داخلية أنشأها
       * الاستبدال نفسه.
       */
      db.prepare(
        `
          DELETE FROM
            customer_payments

          WHERE
            sale_id = ?

            AND notes LIKE ?
          `,
      ).run(
        saleId,

        `تسوية مديونية بسبب استبدال ${exchangeCode}%`,
      );
    }

    if (exchange.customer_id && reverseLoyaltyBalanceAdjustment !== 0) {
      db.prepare(
        `
          UPDATE customers

          SET
            points_balance =
              IFNULL(
                points_balance,
                0
              ) + ?,

            updated_at =
              CURRENT_TIMESTAMP

          WHERE id = ?
          `,
      ).run(
        reverseLoyaltyBalanceAdjustment,

        Number(exchange.customer_id),
      );
    }

    if (exchange.customer_id && earnedAdjustment !== 0) {
      db.prepare(
        `
          INSERT INTO
            loyalty_transactions (
              customer_id,
              sale_id,
              type,
              points,
              amount,
              notes
            )

          VALUES (
            ?,
            ?,
            'adjust',
            ?,
            ?,
            ?
          )
          `,
      ).run(
        Number(exchange.customer_id),

        saleId,

        -earnedAdjustment,

        Math.abs(Number(exchange.difference_amount || 0)),

        `عكس تعديل النقاط المكتسبة بسبب إلغاء ${exchangeCode}`,
      );
    }

    if (exchange.customer_id && redeemedAdjustment !== 0) {
      db.prepare(
        `
          INSERT INTO
            loyalty_transactions (
              customer_id,
              sale_id,
              type,
              points,
              amount,
              notes
            )

          VALUES (
            ?,
            ?,
            'adjust',
            ?,
            ?,
            ?
          )
          `,
      ).run(
        Number(exchange.customer_id),

        saleId,

        redeemedAdjustment,

        Math.abs(Number(exchange.difference_amount || 0)),

        `عكس تعديل النقاط المستخدمة بسبب إلغاء ${exchangeCode}`,
      );
    }

    if (exchange.customer_id) {
      syncCustomerTotalSpent(Number(exchange.customer_id));
    }

    return {
      ok: true,

      exchange_id: exchangeId,

      exchange_code: exchangeCode,

      sale_id: saleId,

      cash_refunded: cashCollectionAmount,

      cash_collected: cashRefundAmount,

      transfer_fee_refunded: transferFeeRefunded,

      transfer_fee: transferFee,

      debt_restored: debtReductionAmount,

      loyalty_balance_reversed: reverseLoyaltyBalanceAdjustment,

      restored_items: items.length,
      cancelled_shift_id: openShift?.id ?? null,
    };
  });

  return tx();
}
