import { getDb } from '../db';
import { roundMoney } from '../../../shared/money';
export type PromotionType =
  'percent' | 'fixed_per_item' | 'fixed_invoice' | 'buy_x_get_y';

export type PromotionScope = 'all' | 'category' | 'products';

export type PromotionInput = {
  name: string;

  type: PromotionType;
  value: number;
  buy_qty?: number | null;
  free_qty?: number | null;
  scope_type: PromotionScope;
  duration_hours?: number | null;
  category_id?: number | null;
  product_ids?: number[];

  actor_id?: number | null;
};

function normalizeProductIds(value?: number[]) {
  return Array.from(
    new Set(
      (value || []).map(Number).filter((id) => Number.isFinite(id) && id > 0),
    ),
  );
}

function normalizePromotionDuration(value?: number | null): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  const hours = Number(value);
  const endTime = Date.now() + hours * 60 * 60 * 1000;

  if (
    !Number.isFinite(hours) ||
    hours <= 0 ||
    !Number.isFinite(new Date(endTime).getTime())
  ) {
    throw new Error('مدة العرض لازم تكون رقم أكبر من صفر');
  }

  return hours;
}

function expirePromotions() {
  getDb()
    .prepare(
      `
      UPDATE promotions
      SET
        is_active = 0,
        updated_at = CURRENT_TIMESTAMP
      WHERE is_active = 1
        AND ends_at IS NOT NULL
        AND ends_at <= ?
    `,
    )
    .run(Date.now());
}

function savePromotionDuration(promotionId: number, value?: number | null) {
  if (value === undefined) return;

  const hours = normalizePromotionDuration(value);
  const db = getDb();

  expirePromotions();

  const current = db
    .prepare(
      `
      SELECT duration_hours, is_active
      FROM promotions
      WHERE id = ?
    `,
    )
    .get(promotionId) as
    { duration_hours: number | null; is_active: number } | undefined;

  if (!current) {
    throw new Error('العرض غير موجود');
  }

  const previousHours =
    current.duration_hours === null ? null : Number(current.duration_hours);

  if (hours === previousHours) return;

  const endsAt =
    current.is_active && hours !== null
      ? Math.round(Date.now() + hours * 60 * 60 * 1000)
      : null;

  db.prepare(
    `
    UPDATE promotions
    SET
      duration_hours = ?,
      ends_at = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  ).run(hours, endsAt, promotionId);
}

function validatePromotion(input: PromotionInput) {
  normalizePromotionDuration(input.duration_hours);
  const name = String(input.name || '').trim();

  if (!name) {
    throw new Error('اسم العرض مطلوب');
  }

  if (
    !['percent', 'fixed_per_item', 'fixed_invoice', 'buy_x_get_y'].includes(
      input.type,
    )
  ) {
    throw new Error('نوع العرض غير صحيح');
  }

  if (input.type === 'buy_x_get_y') {
    const buyQty = Number(input.buy_qty);

    const freeQty = Number(input.free_qty);

    if (!Number.isInteger(buyQty) || buyQty <= 0) {
      throw new Error('كمية الشراء في العرض غير صحيحة');
    }

    if (!Number.isInteger(freeQty) || freeQty <= 0) {
      throw new Error('كمية الهدية في العرض غير صحيحة');
    }
  } else {
    const value = Number(input.value);

    if (!Number.isFinite(value) || value <= 0) {
      throw new Error('قيمة العرض غير صحيحة');
    }

    if (input.type === 'percent' && value > 100) {
      throw new Error('نسبة الخصم لا يمكن أن تتجاوز 100%');
    }

    if (input.type !== 'percent' && roundMoney(value) <= 0) {
      throw new Error('قيمة العرض غير صحيحة');
    }
  }

  if (!['all', 'category', 'products'].includes(input.scope_type)) {
    throw new Error('نطاق العرض غير صحيح');
  }

  const db = getDb();

  if (input.scope_type === 'category') {
    const categoryId = Number(input.category_id);

    const category = db
      .prepare(
        `
          SELECT id
          FROM categories
          WHERE id = ?
            AND is_active = 1
          LIMIT 1
          `,
      )
      .get(categoryId);

    if (!category) {
      throw new Error('اختار تصنيف صحيح للعرض');
    }
  }

  if (input.scope_type === 'products') {
    const productIds = normalizeProductIds(input.product_ids);

    if (productIds.length === 0) {
      throw new Error('اختار منتج واحد على الأقل');
    }

    const placeholders = productIds.map(() => '?').join(', ');

    const row = db
      .prepare(
        `
          SELECT COUNT(*) AS count
          FROM products
          WHERE id IN (
            ${placeholders}
          )
            AND is_active = 1
          `,
      )
      .get(...productIds) as {
      count: number;
    };

    if (Number(row.count || 0) !== productIds.length) {
      throw new Error('يوجد منتج غير صحيح أو غير فعال داخل العرض');
    }
  }
}

function replacePromotionProducts(promotionId: number, productIds: number[]) {
  const db = getDb();

  db.prepare(
    `
    DELETE FROM promotion_products
    WHERE promotion_id = ?
    `,
  ).run(promotionId);

  if (productIds.length === 0) {
    return;
  }

  const insert = db.prepare(
    `
      INSERT INTO promotion_products (
        promotion_id,
        product_id
      )
      VALUES (?, ?)
      `,
  );

  for (const productId of productIds) {
    insert.run(promotionId, productId);
  }
}

function hasProductInsideCategory(productIds: number[], categoryId: number) {
  if (productIds.length === 0 || !categoryId) {
    return false;
  }

  const db = getDb();

  const placeholders = productIds.map(() => '?').join(', ');

  const row = db
    .prepare(
      `
      SELECT id

      FROM products

      WHERE
        id IN (
          ${placeholders}
        )

        AND category_id = ?

      LIMIT 1
      `,
    )
    .get(...productIds, categoryId);

  return Boolean(row);
}

function promotionScopesOverlap(first: any, second: any) {
  if (first.scope_type === 'all' || second.scope_type === 'all') {
    return true;
  }

  if (first.scope_type === 'category' && second.scope_type === 'category') {
    return Number(first.category_id) === Number(second.category_id);
  }

  if (first.scope_type === 'products' && second.scope_type === 'products') {
    const secondIds = new Set((second.product_ids || []).map(Number));

    return (first.product_ids || []).some((id: number) =>
      secondIds.has(Number(id)),
    );
  }

  if (first.scope_type === 'category' && second.scope_type === 'products') {
    return hasProductInsideCategory(
      (second.product_ids || []).map(Number),

      Number(first.category_id),
    );
  }

  if (first.scope_type === 'products' && second.scope_type === 'category') {
    return hasProductInsideCategory(
      (first.product_ids || []).map(Number),

      Number(second.category_id),
    );
  }

  return false;
}

function assertNoActivePromotionConflict(
  candidate: any,
  excludePromotionId = 0,
) {
  expirePromotions();

  const db = getDb();

  const activeRows = db
    .prepare(
      `
      SELECT id

      FROM promotions

      WHERE is_active = 1
        AND id <> ?

      ORDER BY id ASC
      `,
    )
    .all(Number(excludePromotionId || 0)) as Array<{
    id: number;
  }>;

  for (const row of activeRows) {
    const activePromotion = getPromotion(row.id);

    if (!activePromotion) {
      continue;
    }

    if (promotionScopesOverlap(candidate, activePromotion)) {
      throw new Error(
        `لا يمكن تفعيل العرض لأنه يتداخل مع العرض: ${activePromotion.name}`,
      );
    }
  }
}

type PromotionSaleItem = {
  variant_id: number;
  quantity: number;
  unit_price: number;
};

function calculatePromotionForSale(promotion: any, items: PromotionSaleItem[]) {
  const db = getDb();

  const itemDiscounts = items.map(() => 0);
  const itemFreeQuantities = items.map(() => 0);

  const productIds = new Set<number>(
    Array.isArray(promotion.product_ids)
      ? promotion.product_ids.map(Number)
      : [],
  );

  const getVariantScope = db.prepare(
    `
      SELECT
        pv.product_id,
        p.category_id

      FROM product_variants pv

      JOIN products p
        ON p.id = pv.product_id

      WHERE pv.id = ?
      LIMIT 1
      `,
  );

  const eligibleItems = items
    .map((item, index) => {
      const qty = Math.max(0, Number(item.quantity || 0));

      const unitPrice = Math.max(0, Number(item.unit_price || 0));

      const lineTotal = roundMoney(qty * unitPrice);

      const scope = getVariantScope.get(Number(item.variant_id)) as
        | {
            product_id: number;
            category_id: number | null;
          }
        | undefined;

      if (!scope) {
        return null;
      }

      let eligible = false;

      if (promotion.scope_type === 'all') {
        eligible = true;
      }

      if (promotion.scope_type === 'category') {
        eligible = Number(scope.category_id) === Number(promotion.category_id);
      }

      if (promotion.scope_type === 'products') {
        eligible = productIds.has(Number(scope.product_id));
      }

      if (!eligible) {
        return null;
      }

      return {
        index,
        qty,
        unitPrice,
        lineTotal,
      };
    })
    .filter(Boolean) as Array<{
    index: number;
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }>;

  const eligibleItemIndexes = eligibleItems.map((item) => item.index);

  if (eligibleItems.length === 0) {
    return {
      promotion,
      promotion_discount_value: 0,
      eligible_item_indexes: eligibleItemIndexes,
      item_discounts: itemDiscounts,
      item_free_quantities: itemFreeQuantities,
    };
  }

  const value = Math.max(0, Number(promotion.value || 0));

  if (promotion.type === 'buy_x_get_y') {
    const buyQty = Math.floor(Number(promotion.buy_qty || 0));

    const freeQty = Math.floor(Number(promotion.free_qty || 0));

    if (buyQty <= 0 || freeQty <= 0) {
      return {
        promotion,
        promotion_discount_value: 0,
        eligible_item_indexes: eligibleItemIndexes,
        item_discounts: itemDiscounts,
        item_free_quantities: itemFreeQuantities,
      };
    }

    const groupSize = buyQty + freeQty;

    const totalEligibleUnits = eligibleItems.reduce(
      (total, item) => total + Math.floor(item.qty),
      0,
    );

    let remainingFreeUnits =
      Math.floor(totalEligibleUnits / groupSize) * freeQty;

    const cheapestFirst = [...eligibleItems].sort(
      (a, b) => a.unitPrice - b.unitPrice || a.index - b.index,
    );

    for (const item of cheapestFirst) {
      if (remainingFreeUnits <= 0) {
        break;
      }

      const itemUnits = Math.floor(item.qty);

      const freeFromItem = Math.min(remainingFreeUnits, itemUnits);

      itemFreeQuantities[item.index] = freeFromItem;

      itemDiscounts[item.index] = roundMoney(freeFromItem * item.unitPrice);

      remainingFreeUnits -= freeFromItem;
    }
  }

  if (promotion.type === 'percent') {
    const percent = Math.min(value, 100);

    for (const item of eligibleItems) {
      itemDiscounts[item.index] = Math.min(
        item.lineTotal,
        roundMoney(item.lineTotal * (percent / 100)),
      );
    }
  }

  if (promotion.type === 'fixed_per_item') {
    for (const item of eligibleItems) {
      const discountPerItem = Math.min(item.unitPrice, value);

      itemDiscounts[item.index] = Math.min(
        item.lineTotal,
        roundMoney(discountPerItem * item.qty),
      );
    }
  }

  if (promotion.type === 'fixed_invoice') {
    const eligibleSubtotal = roundMoney(
      eligibleItems.reduce((total, item) => total + item.lineTotal, 0),
    );

    const targetDiscount = Math.min(eligibleSubtotal, value);

    let remaining = roundMoney(targetDiscount);

    eligibleItems.forEach((item, index) => {
      const isLast = index === eligibleItems.length - 1;

      let discount = isLast
        ? remaining
        : roundMoney(targetDiscount * (item.lineTotal / eligibleSubtotal));

      discount = Math.min(item.lineTotal, discount);

      itemDiscounts[item.index] = discount;

      remaining = roundMoney(remaining - discount);
    });
  }

  const totalDiscount = roundMoney(
    itemDiscounts.reduce((total, discount) => total + Number(discount || 0), 0),
  );

  return {
    promotion,
    promotion_discount_value: totalDiscount,
    item_discounts: itemDiscounts,
    item_free_quantities: itemFreeQuantities,
    eligible_item_indexes: eligibleItemIndexes,
  };
}

export function calculateActivePromotionsForSale(items: PromotionSaleItem[]) {
  const activePromotions = getActivePromotions();

  const itemDiscounts = items.map(() => 0);

  const itemFreeQuantities = items.map(() => 0);

  const itemPromotionIds: Array<number | null> = items.map(() => null);

  const promotionResults = activePromotions.map((promotion) =>
    calculatePromotionForSale(promotion, items),
  );

  for (const result of promotionResults) {
    const promotionId = Number(result.promotion.id);

    for (const itemIndex of result.eligible_item_indexes) {
      const previousPromotionId = itemPromotionIds[itemIndex];

      if (previousPromotionId && previousPromotionId !== promotionId) {
        throw new Error('يوجد تداخل بين العروض الفعالة على نفس الصنف');
      }

      itemPromotionIds[itemIndex] = promotionId;

      itemDiscounts[itemIndex] = roundMoney(
        Number(result.item_discounts[itemIndex] || 0),
      );

      itemFreeQuantities[itemIndex] = Number(
        result.item_free_quantities[itemIndex] || 0,
      );
    }
  }

  const totalDiscount = roundMoney(
    itemDiscounts.reduce(
      (total, discount) => total + Number(discount || 0),

      0,
    ),
  );

  const appliedResults = promotionResults.filter(
    (result) => Number(result.promotion_discount_value || 0) > 0,
  );

  return {
    active_promotions: activePromotions,

    applied_promotions: appliedResults.map((result) => result.promotion),

    promotion_results: promotionResults,

    promotion_discount_value: totalDiscount,

    item_discounts: itemDiscounts,

    item_free_quantities: itemFreeQuantities,

    item_promotion_ids: itemPromotionIds,
  };
}

export function listPromotions() {
  expirePromotions();
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        pr.*,

        c.name AS category_name,

        (
          SELECT COUNT(*)
          FROM promotion_products pp
          WHERE pp.promotion_id =
            pr.id
        ) AS products_count,

        (
          SELECT GROUP_CONCAT(
            p.name,
            '، '
          )
          FROM promotion_products pp
          JOIN products p
            ON p.id =
              pp.product_id
          WHERE pp.promotion_id =
            pr.id
        ) AS products_names

      FROM promotions pr

      LEFT JOIN categories c
        ON c.id =
          pr.category_id

      ORDER BY
        pr.is_active DESC,
        pr.id DESC
      `,
    )
    .all();
}

export function getPromotion(promotionId: number) {
  expirePromotions();
  const db = getDb();

  const promotion = db
    .prepare(
      `
        SELECT
          pr.*,
          c.name AS category_name

        FROM promotions pr

        LEFT JOIN categories c
          ON c.id =
            pr.category_id

        WHERE pr.id = ?
        LIMIT 1
        `,
    )
    .get(Number(promotionId)) as any;

  if (!promotion) {
    return null;
  }

  const productRows = db
    .prepare(
      `
        SELECT product_id
        FROM promotion_products
        WHERE promotion_id = ?
        ORDER BY product_id ASC
        `,
    )
    .all(Number(promotionId)) as Array<{
    product_id: number;
  }>;

  return {
    ...promotion,

    product_ids: productRows.map((row) => Number(row.product_id)),
  };
}

export function getActivePromotions() {
  expirePromotions();

  const db = getDb();

  const rows = db
    .prepare(
      `
      SELECT id

      FROM promotions

      WHERE is_active = 1

      ORDER BY id ASC
      `,
    )
    .all() as Array<{
    id: number;
  }>;

  return rows.map((row) => getPromotion(Number(row.id))).filter(Boolean);
}

export function createPromotion(input: PromotionInput) {
  validatePromotion(input);

  const db = getDb();

  const productIds =
    input.scope_type === 'products'
      ? normalizeProductIds(input.product_ids)
      : [];

  const categoryId =
    input.scope_type === 'category' ? Number(input.category_id) : null;

  const isBuyXGetY = input.type === 'buy_x_get_y';

  const promotionValue = isBuyXGetY
    ? 0
    : input.type === 'percent'
      ? Number(input.value)
      : roundMoney(input.value);

  const buyQty = isBuyXGetY ? Number(input.buy_qty) : null;

  const freeQty = isBuyXGetY ? Number(input.free_qty) : null;

  const tx = db.transaction(() => {
    const result = db
      .prepare(
        `
            INSERT INTO promotions (
              name,
              type,
              value,
              buy_qty,
              free_qty,
              scope_type,
              category_id,
              is_active,
              created_by
            )
            VALUES (
              ?, ?, ?, ?, ?, ?, ?, 0, ?
            )
            `,
      )
      .run(
        String(input.name).trim(),

        input.type,

        promotionValue,

        buyQty,

        freeQty,

        input.scope_type,

        categoryId,

        input.actor_id ?? null,
      );

    const promotionId = Number(result.lastInsertRowid);

    replacePromotionProducts(promotionId, productIds);
    savePromotionDuration(promotionId, input.duration_hours);
    return promotionId;
  });

  const promotionId = tx();

  return {
    success: true,
    promotionId,
  };
}

export function updatePromotion(
  input: PromotionInput & {
    id: number;
  },
) {
  validatePromotion(input);

  const db = getDb();

  const id = Number(input.id);

  const isBuyXGetY = input.type === 'buy_x_get_y';

  const promotionValue = isBuyXGetY
    ? 0
    : input.type === 'percent'
      ? Number(input.value)
      : roundMoney(input.value);

  const buyQty = isBuyXGetY ? Number(input.buy_qty) : null;

  const freeQty = isBuyXGetY ? Number(input.free_qty) : null;

  const existing = db
    .prepare(
      `
      SELECT
        id,
        is_active

      FROM promotions

      WHERE id = ?

      LIMIT 1
    `,
    )
    .get(id) as
    | {
        id: number;
        is_active: number;
      }
    | undefined;

  if (!existing) {
    throw new Error('العرض غير موجود');
  }

  const productIds =
    input.scope_type === 'products'
      ? normalizeProductIds(input.product_ids)
      : [];

  const categoryId =
    input.scope_type === 'category' ? Number(input.category_id) : null;

  if (Number(existing.is_active || 0) === 1) {
    assertNoActivePromotionConflict(
      {
        ...input,

        id,

        category_id: categoryId,

        product_ids: productIds,
      },

      id,
    );
  }

  const tx = db.transaction(() => {
    db.prepare(
      `
        UPDATE promotions
        SET
          name = ?,
          type = ?,
          value = ?,
          buy_qty = ?,
          free_qty = ?,
          scope_type = ?,
          category_id = ?,
          updated_at =
            CURRENT_TIMESTAMP
        WHERE id = ?
        `,
    ).run(
      String(input.name).trim(),

      input.type,

      promotionValue,

      buyQty,

      freeQty,

      input.scope_type,

      categoryId,

      id,
    );

    replacePromotionProducts(id, productIds);
    savePromotionDuration(id, input.duration_hours);
  });

  tx();

  return {
    success: true,
  };
}

export function togglePromotion(promotionId: number, isActive: number) {
  const db = getDb();
  const id = Number(promotionId);
  const nextActive = Number(isActive) ? 1 : 0;

  const tx = db.transaction(() => {
    expirePromotions();

    const existing = db
      .prepare(
        `
        SELECT id, duration_hours
        FROM promotions
        WHERE id = ?
        LIMIT 1
      `,
      )
      .get(id) as { id: number; duration_hours: number | null } | undefined;

    if (!existing) {
      throw new Error('العرض غير موجود');
    }

    const hours = normalizePromotionDuration(existing.duration_hours);

    const endsAt =
      nextActive && hours !== null
        ? Math.round(Date.now() + hours * 60 * 60 * 1000)
        : null;

    if (nextActive) {
      const promotion = getPromotion(id);

      if (!promotion) {
        throw new Error('العرض غير موجود');
      }

      assertNoActivePromotionConflict(promotion, id);
    }

    db.prepare(
      `
      UPDATE promotions
      SET
        is_active = ?,
        ends_at = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    ).run(nextActive, endsAt, id);

    return {
      success: true,
      is_active: nextActive,
    };
  });

  return tx();
}

export function getPromotionAuditSnapshot(id: number) {
  const db = getDb();

  const promotion = db
    .prepare(
      `
    SELECT
      pr.id,
      pr.name,
      pr.type,
      pr.value,
      pr.buy_qty,
      pr.free_qty,
      pr.scope_type,
      pr.category_id,
      c.name AS category_name,
      pr.duration_hours,
      pr.ends_at,
      pr.is_active
    FROM promotions pr
    LEFT JOIN categories c ON c.id = pr.category_id
    WHERE pr.id = ?
  `,
    )
    .get(id) as Record<string, unknown> | undefined;

  if (!promotion) {
    throw new Error('Promotion audit snapshot not found.');
  }

  const products = db
    .prepare(
      `
    SELECT
      pp.product_id,
      p.name AS product_name
    FROM promotion_products pp
    LEFT JOIN products p ON p.id = pp.product_id
    WHERE pp.promotion_id = ?
    ORDER BY pp.product_id ASC
  `,
    )
    .all(id);

  return {
    ...promotion,
    products,
  };
}
