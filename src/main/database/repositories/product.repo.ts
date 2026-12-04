import { getDb } from '../db';
import { receiveStockAtCost } from '../inventory-cost';
import { preservePrecision, roundMoney } from '../../../shared/money';

export type CategoryRow = {
  id: number;
  name: string;
  description: string | null;
  is_active: number;
  created_at: string;
};

export type ProductRow = {
  id: number;
  name: string;
  category_id: number | null;
  category_name: string | null;
  image_path: string | null;
  description: string | null;
  is_active: number;
  created_at: string;
  variants_count: number;
  active_variants_count: number;
};

export type ProductVariantInput = {
  barcode: string;
  size: string;
  color: string;
  buy_price: number;
  sell_price: number;

  discount_price?: number | null;

  min_stock: number;
  opening_qty?: number;
};

export type CreateProductInput = {
  actor_id?: number | null;
  name: string;
  category_id: number | null;
  image_path?: string | null;
  description?: string | null;
  variants: ProductVariantInput[];
};

const STOCK_SUM_SQL = `
  IFNULL(SUM(
    CASE
      WHEN sm.type = 'in' THEN sm.quantity
      WHEN sm.type = 'out' THEN -sm.quantity
      ELSE 0
    END
  ), 0)
`;

function getCurrentVariantStock(
  db: ReturnType<typeof getDb>,
  variantId: number,
): number {
  const row = db
    .prepare(
      `
      SELECT
        IFNULL(SUM(
          CASE
            WHEN type = 'in' THEN quantity
            WHEN type = 'out' THEN -quantity
            ELSE 0
          END
        ), 0) AS stock
      FROM stock_movements
      WHERE variant_id = ?
    `,
    )
    .get(variantId) as { stock: number } | undefined;

  return Number(row?.stock || 0);
}

function addVariantToOpenStockCountSessions(
  db: ReturnType<typeof getDb>,
  variantId: number,
  productId: number,
) {
  const product = db
    .prepare(
      `
      SELECT
        id,
        category_id,
        is_active
      FROM products
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(productId) as
    | {
        id: number;
        category_id: number | null;
        is_active: number;
      }
    | undefined;

  if (!product || Number(product.is_active) !== 1) {
    return;
  }

  const systemStock = getCurrentVariantStock(db, variantId);

  db.prepare(
    `
    INSERT OR IGNORE INTO stock_count_items (
      session_id,
      variant_id,
      system_stock,
      actual_stock
    )

    SELECT
      scs.id,
      ?,
      ?,
      NULL

    FROM stock_count_sessions scs

    WHERE scs.status = 'open'

      AND (
        scs.category_id IS NULL
        OR scs.category_id = ?
      )
    `,
  ).run(variantId, systemStock, product.category_id);
}

function removeVariantFromOpenStockCountSessions(
  db: ReturnType<typeof getDb>,
  variantId: number,
) {
  db.prepare(
    `
    DELETE FROM stock_count_items
    WHERE variant_id = ?
      AND session_id IN (
        SELECT id
        FROM stock_count_sessions
        WHERE status = 'open'
      )
    `,
  ).run(variantId);
}

function syncVariantOpenStockCountMembership(
  db: ReturnType<typeof getDb>,
  variantId: number,
) {
  const variant = db
    .prepare(
      `
      SELECT
        id,
        product_id,
        is_active
      FROM product_variants
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(variantId) as
    | {
        id: number;
        product_id: number;
        is_active: number;
      }
    | undefined;

  if (!variant) {
    return;
  }

  if (Number(variant.is_active) !== 1) {
    removeVariantFromOpenStockCountSessions(db, variantId);
    return;
  }

  addVariantToOpenStockCountSessions(
    db,
    Number(variant.id),
    Number(variant.product_id),
  );
}

function syncProductOpenStockCountMembership(
  db: ReturnType<typeof getDb>,
  productId: number,
) {
  const product = db
    .prepare(
      `
      SELECT
        id,
        is_active
      FROM products
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(productId) as
    | {
        id: number;
        is_active: number;
      }
    | undefined;

  if (!product) {
    return;
  }

  const variants = db
    .prepare(
      `
      SELECT
        id,
        is_active
      FROM product_variants
      WHERE product_id = ?
      `,
    )
    .all(productId) as Array<{
    id: number;
    is_active: number;
  }>;

  for (const variant of variants) {
    if (Number(product.is_active) === 1 && Number(variant.is_active) === 1) {
      addVariantToOpenStockCountSessions(db, Number(variant.id), productId);
    } else {
      removeVariantFromOpenStockCountSessions(db, Number(variant.id));
    }
  }
}

function ensureBarcodeAvailable(barcode: string, exceptVariantId?: number) {
  const db = getDb();
  const cleanBarcode = String(barcode || '').trim();

  if (!cleanBarcode) {
    throw new Error('الباركود مطلوب');
  }

  const existing = db
    .prepare(
      `
      SELECT variant_id
      FROM product_variant_barcode_history
      WHERE barcode = ?
      LIMIT 1
      `,
    )
    .get(cleanBarcode) as { variant_id: number } | undefined;

  if (
    existing &&
    Number(existing.variant_id) !== Number(exceptVariantId || 0)
  ) {
    throw new Error(
      `الباركود "${cleanBarcode}" مستخدم بالفعل أو مرتبط سابقًا بصنف آخر`,
    );
  }
}

function ensureInputBarcodesAreUnique(variants: ProductVariantInput[]) {
  const seen = new Set<string>();

  for (const variant of variants) {
    const barcode = String(variant.barcode || '').trim();

    if (!barcode) {
      throw new Error('الباركود مطلوب');
    }

    if (seen.has(barcode)) {
      throw new Error(`الباركود "${barcode}" مكرر في نفس المنتج`);
    }

    seen.add(barcode);
    ensureBarcodeAvailable(barcode);
  }
}

function validateVariantNumbers(
  variant: ProductVariantInput | AddProductVariantInput | UpdateVariantInput,
) {
  const rawBuyPrice = Number(variant.buy_price);

  const rawSellPrice = Number(variant.sell_price);

  const minStock = Number(variant.min_stock);

  if (!Number.isFinite(rawBuyPrice) || rawBuyPrice < 0) {
    throw new Error('سعر الشراء غير صحيح');
  }

  if (!Number.isFinite(rawSellPrice) || rawSellPrice < 0) {
    throw new Error('سعر البيع غير صحيح');
  }

  const sellPrice = roundMoney(rawSellPrice);

  if (variant.discount_price !== null && variant.discount_price !== undefined) {
    const rawDiscountPrice = Number(variant.discount_price);

    if (!Number.isFinite(rawDiscountPrice) || rawDiscountPrice <= 0) {
      throw new Error('السعر بعد الخصم غير صحيح');
    }

    const discountPrice = roundMoney(rawDiscountPrice);

    if (discountPrice <= 0) {
      throw new Error('السعر بعد الخصم غير صحيح');
    }

    if (discountPrice >= sellPrice) {
      throw new Error('السعر بعد الخصم يجب أن يكون أقل من سعر البيع الأصلي');
    }
  }

  if (!Number.isFinite(minStock) || minStock < 0) {
    throw new Error('حد المخزون الأدنى غير صحيح');
  }
}

export function getCategories(includeInactive = false): CategoryRow[] {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT id, name, description, is_active, created_at
      FROM categories
      WHERE ${includeInactive ? '1=1' : 'is_active = 1'}
      ORDER BY is_active DESC, name ASC
      `,
    )
    .all() as CategoryRow[];
}

export function createCategory(input: {
  name: string;
  description?: string | null;
}) {
  const db = getDb();
  const name = String(input.name || '').trim();

  if (!name) {
    throw new Error('اسم التصنيف مطلوب');
  }

  const existing = db
    .prepare(`SELECT id, is_active FROM categories WHERE name = ? LIMIT 1`)
    .get(name) as { id: number; is_active: number } | undefined;

  if (existing) {
    if (Number(existing.is_active) === 1) {
      throw new Error('التصنيف موجود بالفعل');
    }

    db.prepare(
      `
      UPDATE categories
      SET is_active = 1,
          description = ?
      WHERE id = ?
      `,
    ).run(input.description ?? null, existing.id);

    return { success: true, id: existing.id, reactivated: true };
  }

  const result = db
    .prepare(
      `
      INSERT INTO categories (name, description, is_active)
      VALUES (?, ?, 1)
      `,
    )
    .run(name, input.description ?? null);

  return {
    success: true,
    id: Number(result.lastInsertRowid),
  };
}

export function updateCategory(input: {
  id: number;
  name: string;
  description?: string | null;
}) {
  const db = getDb();
  const id = Number(input.id);
  const name = String(input.name || '').trim();

  if (!id) {
    throw new Error('التصنيف غير صحيح');
  }

  if (!name) {
    throw new Error('اسم التصنيف مطلوب');
  }

  const duplicate = db
    .prepare(`SELECT id FROM categories WHERE name = ? AND id <> ? LIMIT 1`)
    .get(name, id);

  if (duplicate) {
    throw new Error('يوجد تصنيف آخر بنفس الاسم');
  }

  db.prepare(
    `
    UPDATE categories
    SET name = ?,
        description = ?
    WHERE id = ?
    `,
  ).run(name, input.description ?? null, id);

  return { success: true };
}

export function toggleCategoryActive(categoryId: number, isActive: number) {
  const db = getDb();
  const id = Number(categoryId);

  if (!id) {
    throw new Error('التصنيف غير صحيح');
  }

  db.prepare(
    `
    UPDATE categories
    SET is_active = ?
    WHERE id = ?
    `,
  ).run(Number(isActive) ? 1 : 0, id);

  return { success: true };
}

export function getProducts(
  search = '',
  includeInactive = false,
  categoryId?: number | string | null,
): ProductRow[] {
  const db = getDb();
  const term = search.trim();
  const query = `%${term}%`;

  const categoryFilter = String(categoryId ?? 'all');

  const isUncategorized = categoryFilter === 'uncategorized';

  const selectedCategoryId =
    !isUncategorized && categoryFilter !== 'all'
      ? Number(categoryFilter)
      : null;

  const hasSelectedCategory =
    selectedCategoryId !== null &&
    Number.isFinite(selectedCategoryId) &&
    selectedCategoryId > 0;

  const categorySql = isUncategorized
    ? `AND p.category_id IS NULL`
    : hasSelectedCategory
      ? `AND p.category_id = ?`
      : '';

  const params = [
    ...(hasSelectedCategory ? [selectedCategoryId] : []),

    query,
    query,
    term,
    query,
    query,
  ];

  return db
    .prepare(
      `
      SELECT
        p.id,
        p.name,
        p.category_id,
        c.name as category_name,
        p.image_path,
        p.description,
        p.is_active,
        p.created_at,

        (
          SELECT COUNT(*)
          FROM product_variants v
          WHERE v.product_id = p.id
        ) as variants_count,

        (
          SELECT COUNT(*)
          FROM product_variants v
          WHERE v.product_id = p.id
            AND v.is_active = 1
        ) as active_variants_count

      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE
        (${includeInactive ? '1=1' : 'p.is_active = 1'})
        ${categorySql}
        AND (
          p.name LIKE ?
          OR IFNULL(c.name, '') LIKE ?
          OR EXISTS (
            SELECT 1
            FROM product_variants v
            WHERE v.product_id = p.id
              AND (
                IFNULL(v.barcode, '') LIKE ?
                OR IFNULL(v.size, '') LIKE ?
                OR IFNULL(v.color, '') LIKE ?
              )
          )
        )
      ORDER BY p.id DESC
      `,
    )
    .all(...params) as ProductRow[];
}

export function listProductsPage(input?: {
  search?: string;
  includeInactive?: boolean;
  categoryId?: number | string | null;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const term = String(input?.search || '').trim();
  const query = `%${term}%`;

  const includeInactive = Boolean(input?.includeInactive);

  const categoryFilter = String(input?.categoryId ?? 'all');

  const isUncategorized = categoryFilter === 'uncategorized';

  const selectedCategoryId =
    !isUncategorized && categoryFilter !== 'all'
      ? Number(categoryFilter)
      : null;

  const hasSelectedCategory =
    selectedCategoryId !== null &&
    Number.isFinite(selectedCategoryId) &&
    selectedCategoryId > 0;

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);

  const offset = Math.max(Number(input?.offset || 0), 0);

  const categorySql = isUncategorized
    ? `AND p.category_id IS NULL`
    : hasSelectedCategory
      ? `AND p.category_id = ?`
      : '';

  const searchSql = term
    ? `
      AND (
        p.name LIKE ?
        OR IFNULL(c.name, '') LIKE ?

        OR EXISTS (
          SELECT 1
          FROM product_variants v
          WHERE v.product_id = p.id
            AND (
              IFNULL(v.barcode, '') LIKE ?
              OR IFNULL(v.size, '') LIKE ?
              OR IFNULL(v.color, '') LIKE ?
            )
        )
      )
    `
    : '';

  const params: any[] = [
    ...(hasSelectedCategory ? [selectedCategoryId] : []),

    ...(term ? [query, query, term, query, query] : []),
  ];

  const whereSql = `
    WHERE
      (${includeInactive ? '1=1' : 'p.is_active = 1'})
      ${categorySql}
      ${searchSql}
  `;

  const rows = db
    .prepare(
      `
      SELECT
        p.id,
        p.name,
        p.category_id,
        c.name AS category_name,
        p.image_path,
        p.description,
        p.is_active,
        p.created_at,

        (
          SELECT COUNT(*)
          FROM product_variants v
          WHERE v.product_id = p.id
        ) AS variants_count,

        (
          SELECT COUNT(*)
          FROM product_variants v
          WHERE v.product_id = p.id
            AND v.is_active = 1
        ) AS active_variants_count

      FROM products p

      LEFT JOIN categories c
        ON c.id = p.category_id

      ${whereSql}

      ORDER BY p.id DESC

      LIMIT ?
      OFFSET ?
    `,
    )
    .all(...params, limit, offset);

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total

      FROM products p

      LEFT JOIN categories c
        ON c.id = p.category_id

      ${whereSql}
    `,
    )
    .get(...params) as {
    total: number;
  };

  return {
    rows,
    total: Number(totalRow?.total || 0),
    limit,
    offset,
  };
}

export function getProductVariants(productId: number, includeInactive = true) {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        v.id,
        v.product_id,
        v.barcode,
        v.size,
        v.color,
        v.buy_price,
        v.sell_price,
        v.discount_price,
        v.min_stock,
        v.is_active,
        ${STOCK_SUM_SQL} as stock
      FROM product_variants v
      LEFT JOIN stock_movements sm ON sm.variant_id = v.id
      WHERE v.product_id = ?
        AND (${includeInactive ? '1=1' : 'v.is_active = 1'})
      GROUP BY
        v.id,
        v.product_id,
        v.barcode,
        v.size,
        v.color,
        v.buy_price,
        v.sell_price,
        v.discount_price,
        v.min_stock,
        v.is_active
      ORDER BY v.id ASC
      `,
    )
    .all(productId);
}

export function toggleVariantActive(variantId: number, isActive: number) {
  const db = getDb();
  const nextActive = Number(isActive) ? 1 : 0;

  const tx = db.transaction(() => {
    db.prepare(
      `
      UPDATE product_variants
      SET is_active = ?
      WHERE id = ?
      `,
    ).run(nextActive, variantId);

    syncVariantOpenStockCountMembership(db, Number(variantId));
  });

  tx();

  return { success: true };
}

export function createProduct(input: CreateProductInput) {
  const db = getDb();

  if (!input.name?.trim()) {
    throw new Error('اسم المنتج مطلوب');
  }

  if (!input.variants?.length) {
    throw new Error('لازم تضيف صنف واحد على الأقل');
  }

  ensureInputBarcodesAreUnique(input.variants);

  for (const variant of input.variants) {
    validateVariantNumbers(variant);
  }

  const tx = db.transaction(() => {
    const productResult = db
      .prepare(
        `
        INSERT INTO products (name, category_id, image_path, description, is_active)
        VALUES (?, ?, ?, ?, 1)
        `,
      )
      .run(
        input.name.trim(),
        input.category_id,
        input.image_path ?? null,
        input.description ?? null,
      );

    const productId = Number(productResult.lastInsertRowid);

    const insertVariant = db.prepare(
      `
      INSERT INTO product_variants (
        product_id,
        barcode,
        size,
        color,
        buy_price,
        sell_price,
        discount_price,
        min_stock,
        is_active
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      `,
    );

    for (const variant of input.variants) {
      const variantResult = insertVariant.run(
        productId,
        variant.barcode.trim(),
        variant.size.trim(),
        variant.color.trim(),
        preservePrecision(variant.buy_price),
        roundMoney(variant.sell_price),
        variant.discount_price == null
          ? null
          : roundMoney(variant.discount_price),
        variant.min_stock,
      );

      const variantId = Number(variantResult.lastInsertRowid);
      const openingQty = Number(variant.opening_qty ?? 0);

      if (!Number.isFinite(openingQty) || openingQty < 0) {
        throw new Error('كمية المخزون الافتتاحي غير صحيحة');
      }

      if (openingQty > 0) {
        receiveStockAtCost(db, {
          variant_id: variantId,

          quantity: openingQty,

          unit_cost: preservePrecision(variant.buy_price),
          created_by: input.actor_id ?? null,
          reference_id: productId,

          reference_type: 'opening_stock',

          notes: 'رصيد افتتاحي عند إنشاء المنتج',
        });
      }
      addVariantToOpenStockCountSessions(db, variantId, productId);
    }

    return productId;
  });

  const productId = tx();
  return { success: true, productId };
}

export type AddProductVariantInput = {
  actor_id?: number | null;
  product_id: number;
  barcode: string;
  size: string;
  color: string;
  buy_price: number;
  sell_price: number;

  discount_price?: number | null;

  min_stock: number;
  opening_qty?: number;
};

export function addProductVariant(input: AddProductVariantInput) {
  const db = getDb();

  const cleanBarcode = String(input.barcode || '').trim();
  ensureBarcodeAvailable(cleanBarcode);
  validateVariantNumbers(input);

  const tx = db.transaction(() => {
    const product = db
      .prepare(`SELECT id FROM products WHERE id = ? LIMIT 1`)
      .get(input.product_id);

    if (!product) {
      throw new Error('المنتج غير موجود');
    }

    const variantResult = db
      .prepare(
        `
        INSERT INTO product_variants (
          product_id,
          barcode,
          size,
          color,
          buy_price,
          sell_price,
          discount_price,
          min_stock,
          is_active
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
        `,
      )
      .run(
        input.product_id,
        cleanBarcode,
        input.size.trim(),
        input.color.trim(),
        preservePrecision(input.buy_price),

        roundMoney(input.sell_price),

        input.discount_price == null ? null : roundMoney(input.discount_price),
        input.min_stock,
      );

    const variantId = Number(variantResult.lastInsertRowid);
    const openingQty = Number(input.opening_qty ?? 0);

    if (!Number.isFinite(openingQty) || openingQty < 0) {
      throw new Error('كمية المخزون الافتتاحي غير صحيحة');
    }

    if (openingQty > 0) {
      receiveStockAtCost(db, {
        variant_id: variantId,

        quantity: openingQty,

        unit_cost: preservePrecision(input.buy_price),
        created_by: input.actor_id ?? null,
        reference_id: input.product_id,

        reference_type: 'opening_stock',

        notes: 'رصيد افتتاحي عند إضافة صنف جديد',
      });
    }

    addVariantToOpenStockCountSessions(db, variantId, input.product_id);

    return variantId;
  });

  const variantId = tx();

  return {
    success: true,
    variantId,
  };
}

export type UpdateVariantInput = {
  id: number;
  barcode: string;
  size: string;
  color: string;
  buy_price: number;
  sell_price: number;

  discount_price?: number | null;

  min_stock: number;
  is_active?: number;
};

export type UpdateProductInput = {
  id: number;
  name: string;
  category_id: number | null;
  description?: string | null;
  image_path?: string | null;
  variants?: UpdateVariantInput[];
};

function updateVariantInsideTransaction(
  db: ReturnType<typeof getDb>,
  input: UpdateVariantInput,
  expectedProductId?: number,
) {
  const variantId = Number(input.id);

  if (!variantId) {
    throw new Error('الصنف غير صحيح');
  }

  const existingVariant = db
    .prepare(
      `
      SELECT
        id,
        product_id
      FROM product_variants
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(variantId) as
    | {
        id: number;
        product_id: number;
      }
    | undefined;

  if (!existingVariant) {
    throw new Error('الصنف غير موجود');
  }

  if (
    expectedProductId &&
    Number(existingVariant.product_id) !== Number(expectedProductId)
  ) {
    throw new Error('أحد الأصناف لا يتبع المنتج المحدد');
  }

  const cleanBarcode = String(input.barcode || '').trim();

  ensureBarcodeAvailable(cleanBarcode, variantId);
  validateVariantNumbers(input);

  const nextActive = input.is_active ?? 1;

  db.prepare(
    `
    UPDATE product_variants
    SET
      barcode = ?,
      size = ?,
      color = ?,
      buy_price = ?,
      sell_price = ?,
      discount_price = ?,
      min_stock = ?,
      is_active = ?
    WHERE id = ?
    `,
  ).run(
    cleanBarcode,
    input.size.trim(),
    input.color.trim(),
    preservePrecision(input.buy_price),

    roundMoney(input.sell_price),

    input.discount_price == null ? null : roundMoney(input.discount_price),
    input.min_stock,
    nextActive,
    variantId,
  );

  syncVariantOpenStockCountMembership(db, variantId);
}

export function updateProduct(input: UpdateProductInput) {
  const db = getDb();

  const productId = Number(input.id);
  const cleanName = input.name?.trim();

  if (!productId) {
    throw new Error('المنتج غير صحيح');
  }

  if (!cleanName) {
    throw new Error('اسم المنتج مطلوب');
  }

  const variants = Array.isArray(input.variants) ? input.variants : [];

  const tx = db.transaction(() => {
    const product = db
      .prepare(
        `
        SELECT id
        FROM products
        WHERE id = ?
        LIMIT 1
        `,
      )
      .get(productId);

    if (!product) {
      throw new Error('المنتج غير موجود');
    }

    db.prepare(
      `
      UPDATE products
      SET
        name = ?,
        category_id = ?,
        description = ?,
        image_path = ?
      WHERE id = ?
      `,
    ).run(
      cleanName,
      input.category_id,
      input.description ?? null,
      input.image_path ?? null,
      productId,
    );

    for (const variant of variants) {
      updateVariantInsideTransaction(db, variant, productId);
    }
  });

  tx();

  return {
    success: true,
    productId,
    variants_count: variants.length,
  };
}

export function updateVariant(input: UpdateVariantInput) {
  const db = getDb();

  const tx = db.transaction(() => {
    updateVariantInsideTransaction(db, input);
  });

  tx();

  return { success: true };
}

export function toggleProductActive(productId: number, isActive: number) {
  const db = getDb();
  const nextActive = Number(isActive) ? 1 : 0;

  const tx = db.transaction(() => {
    db.prepare(
      `
      UPDATE products
      SET is_active = ?
      WHERE id = ?
      `,
    ).run(nextActive, productId);

    syncProductOpenStockCountMembership(db, Number(productId));
  });

  tx();

  return { success: true };
}

export type SaleSearchVariantRow = {
  variant_id: number;
  product_id: number;
  product_name: string;
  category_id: number | null;
  category_name: string | null;
  barcode: string;
  size: string;
  color: string;
  sell_price: number;
  original_sell_price: number;
  discount_price: number | null;
  buy_price: number;
  stock: number;
  min_stock: number;
  is_active: number;
};

export function searchSaleVariants(
  input:
    | string
    | { query?: string; categoryId?: number | string | null; limit?: number },
  limit = 30,
): SaleSearchVariantRow[] {
  const db = getDb();

  const trimmed =
    typeof input === 'string'
      ? input.trim()
      : String(input?.query || '').trim();

  if (!trimmed) {
    return [];
  }

  const rawCategoryId = typeof input === 'string' ? null : input?.categoryId;
  const categoryId =
    rawCategoryId && rawCategoryId !== 'all' ? Number(rawCategoryId) : null;

  const safeLimit =
    typeof input === 'string'
      ? limit
      : Math.min(Math.max(Number(input?.limit || limit), 1), 100);

  const params: any[] = [];

  let categorySql = '';

  if (categoryId && Number.isFinite(categoryId) && categoryId > 0) {
    categorySql = `AND p.category_id = ?`;
    params.push(categoryId);
  }

  const likeQuery = `%${trimmed}%`;

  params.push(
    likeQuery,
    likeQuery,
    likeQuery,
    likeQuery,
    trimmed,
    trimmed,
    safeLimit,
  );

  return db
    .prepare(
      `
      SELECT
        v.id as variant_id,
        p.id as product_id,
        p.name as product_name,
        p.category_id as category_id,
        c.name as category_name,
        v.barcode,
        v.size,
        v.color,
        v.sell_price AS original_sell_price,

        CASE
          WHEN v.discount_price IS NOT NULL
            AND v.discount_price > 0
            AND v.discount_price < v.sell_price
          THEN v.discount_price
          ELSE v.sell_price
        END AS sell_price,

        v.discount_price,
        v.buy_price,
        v.min_stock,
        v.is_active,
        ${STOCK_SUM_SQL} as stock
      FROM product_variants v
      INNER JOIN products p ON p.id = v.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN stock_movements sm ON sm.variant_id = v.id
      WHERE p.is_active = 1
        AND v.is_active = 1
        ${categorySql}
        AND (
          v.barcode LIKE ?
          OR p.name LIKE ?
          OR IFNULL(v.size, '') LIKE ?
          OR IFNULL(v.color, '') LIKE ?
          OR EXISTS (
            SELECT 1
            FROM product_variant_barcode_history history
            WHERE history.variant_id = v.id
              AND history.barcode = ?
          )
        )
      GROUP BY
        v.id,
        p.id,
        p.name,
        p.category_id,
        c.name,
        v.barcode,
        v.size,
        v.color,
        v.sell_price,
        v.discount_price,
        v.buy_price,
        v.min_stock,
        v.is_active
      HAVING stock > 0
      ORDER BY
        CASE WHEN v.barcode = ? THEN 0 ELSE 1 END,
        p.name ASC
      LIMIT ?
      `,
    )
    .all(...params) as SaleSearchVariantRow[];
}

export function getVariantByBarcode(
  barcode: string,
): SaleSearchVariantRow | undefined {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT
        v.id as variant_id,
        p.id as product_id,
        p.name as product_name,
        p.category_id as category_id,
        c.name as category_name,
        v.barcode,
        v.size,
        v.color,
        v.sell_price AS original_sell_price,

        CASE
          WHEN v.discount_price IS NOT NULL
            AND v.discount_price > 0
            AND v.discount_price < v.sell_price
          THEN v.discount_price
          ELSE v.sell_price
        END AS sell_price,

        v.discount_price,
        v.buy_price,
        v.min_stock,
        v.is_active,
        ${STOCK_SUM_SQL} as stock
      FROM product_variants v
      INNER JOIN products p ON p.id = v.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN stock_movements sm ON sm.variant_id = v.id
      WHERE p.is_active = 1
        AND v.is_active = 1
        AND v.id = (
          SELECT history.variant_id
          FROM product_variant_barcode_history history
          WHERE history.barcode = ?
        )
      GROUP BY
        v.id,
        p.id,
        p.name,
        p.category_id,
        c.name,
        v.barcode,
        v.size,
        v.color,
        v.sell_price,
        v.discount_price,
        v.buy_price,
        v.min_stock,
        v.is_active
      LIMIT 1
      `,
    )
    .get(barcode) as SaleSearchVariantRow | undefined;
}

export function getCatalogVariantSnapshots(variantIds: number[]) {
  const db = getDb();

  const ids = [
    ...new Set(
      variantIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0),
    ),
  ].slice(0, 500);

  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(', ');

  return db
    .prepare(
      `
      SELECT
        v.id AS variant_id,
        v.product_id,
        p.name AS product_name,
        p.category_id,
        c.name AS category_name,
        v.barcode,
        v.size,
        v.color,
        v.sell_price AS original_sell_price,

        CASE
          WHEN v.discount_price > 0
            AND v.discount_price < v.sell_price
          THEN v.discount_price
          ELSE v.sell_price
        END AS sell_price,

        v.discount_price,
        v.min_stock,
        v.is_active,
        p.is_active AS product_is_active,

        IFNULL((
          SELECT SUM(
            CASE
              WHEN sm.type = 'in' THEN sm.quantity
              WHEN sm.type = 'out' THEN -sm.quantity
              ELSE 0
            END
          )
          FROM stock_movements sm
          WHERE sm.variant_id = v.id
        ), 0) AS stock

      FROM product_variants v

      JOIN products p
        ON p.id = v.product_id

      LEFT JOIN categories c
        ON c.id = p.category_id

      WHERE v.id IN (${placeholders})
      `,
    )
    .all(...ids) as Array<{
    variant_id: number;
    product_id: number;
    product_name: string;
    category_id: number | null;
    category_name: string | null;
    barcode: string | null;
    size: string | null;
    color: string | null;
    original_sell_price: number;
    sell_price: number;
    discount_price: number | null;
    min_stock: number;
    is_active: number;
    product_is_active: number;
    stock: number;
  }>;
}

export function getCatalogAuditSnapshot(
  type: 'category' | 'product' | 'variant',
  id: number,
): Record<string, unknown> {
  const db = getDb();

  const queries = {
    category: `
      SELECT
        id,
        name,
        description,
        is_active
      FROM categories
      WHERE id = ?
    `,

    product: `
      SELECT
        p.id,
        p.name,
        p.category_id,
        c.name AS category_name,
        p.description,
        p.is_active,
        CASE
          WHEN p.image_path IS NOT NULL AND p.image_path <> ''
          THEN 1
          ELSE 0
        END AS has_image
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id = ?
    `,

    variant: `
      SELECT
        v.id,
        v.product_id,
        p.name AS product_name,
        v.barcode,
        v.size,
        v.color,
        v.buy_price,
        v.sell_price,
        v.discount_price,
        v.min_stock,
        v.is_active
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.id = ?
    `,
  };

  const row = db.prepare(queries[type]).get(id) as
    Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('Catalog audit snapshot not found.');
  }

  return row;
}
