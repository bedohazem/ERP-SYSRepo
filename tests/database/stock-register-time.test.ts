import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';

import { getStockMovements } from '../../src/main/database/repositories/inventory.repo';

describe('stock register execution time', () => {
  beforeEach(() => {
    closeDb();
    vi.stubEnv('TZ', process.env.TZ || 'UTC');
    getDb();
    resetDatabaseData();
  }, 30_000);

  afterEach(() => {
    closeDb();
    vi.unstubAllEnvs();
  });

  it('filters stock movement dates by Cairo and preserves quantity', () => {
    createProduct({
      name: 'Time Test Product',
      category_id: null,
      image_path: null,
      description: null,
      variants: [
        {
          barcode: 'STOCKTIME001',
          size: 'M',
          color: 'Black',
          buy_price: 100,
          sell_price: 150,
          min_stock: 1,
          opening_qty: 0,
        },
      ],
    });

    const variant = getVariantByBarcode('STOCKTIME001') as {
      variant_id: number;
    };

    const insert = getDb().prepare(`
      INSERT INTO stock_movements (
        variant_id,
        type,
        quantity,
        reference_type,
        created_by,
        created_at
      )
      VALUES (?, 'in', ?, 'manual_adjust', 1, ?)
    `);

    insert.run(variant.variant_id, 1, '2026-07-31 20:59:59');

    insert.run(variant.variant_id, 2, '2026-07-31 21:00:00');

    insert.run(variant.variant_id, 3, '2026-08-01 20:59:59');

    insert.run(variant.variant_id, 4, '2026-08-01 21:00:00');

    const august = getStockMovements({
      variant_id: variant.variant_id,
      date_from: '2026-08-01',
      date_to: '2026-08-01',
    });

    expect(august.total).toBe(2);

    expect(august.rows[0]).toMatchObject({
      quantity: 3,
      created_at: '2026-08-01 20:59:59',
    });

    expect(august.rows[1]).toMatchObject({
      quantity: 2,
      created_at: '2026-07-31 21:00:00',
    });

    const july = getStockMovements({
      variant_id: variant.variant_id,
      date_from: '2026-07-31',
      date_to: '2026-07-31',
    });

    expect(july.total).toBe(1);
    expect(july.rows[0]).toMatchObject({ quantity: 1 });

    const nextDay = getStockMovements({
      variant_id: variant.variant_id,
      date_from: '2026-08-02',
      date_to: '2026-08-02',
    });

    expect(nextDay.total).toBe(1);
    expect(nextDay.rows[0]).toMatchObject({ quantity: 4 });
  });
});
