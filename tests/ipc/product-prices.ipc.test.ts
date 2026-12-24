import { EventEmitter } from 'node:events';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createCategory,
  createProduct,
  getVariantByBarcode,
  toggleProductActive,
  toggleVariantActive,
} from '../../src/main/database/repositories/product.repo';
import {
  createUser,
  findUserByUsername,
  getEffectiveUserPermissions,
  setUserPermissions,
} from '../../src/main/database/repositories/user.repo';
import { startAuthSession } from '../../src/main/auth-session';
import { registerProductsIpc } from '../../src/main/ipc/products.ipc';
import type {
  PriceCommand,
  PricePreview,
  PriceRow,
} from '../../src/shared/price-management';

// ERP_PRICE_MANAGEMENT_V17
const handlers = new Map<
  string,
  (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
>();
function client(userId?: number) {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
  });
  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;
  if (userId !== undefined) startAuthSession(event, userId);
  return event;
}
async function invoke<T = unknown>(
  event: IpcMainInvokeEvent,
  channel: string,
  input?: unknown,
): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('Missing handler: ' + channel);
  return (await handler(event, input)) as T;
}
function seed(
  barcode: string,
  discount_price: number | null = null,
  category_id: number | null = null,
) {
  const product = createProduct({
    name: barcode,
    category_id,
    variants: [
      {
        barcode,
        size: 'M',
        color: 'Black',
        buy_price: 60,
        sell_price: 145,
        discount_price,
        min_stock: 0,
        opening_qty: 2,
      },
    ],
  });
  const row = getVariantByBarcode(barcode)!;
  return { productId: product.productId, variantId: Number(row.variant_id) };
}
const bulk: PriceCommand = {
  kind: 'bulk',
  direction: 'increase',
  unit: 'amount',
  amount: 20,
};

function readSnapshot() {
  const db = getDb();
  return {
    products: db.prepare('SELECT * FROM products ORDER BY id').all(),
    variants: db.prepare('SELECT * FROM product_variants ORDER BY id').all(),
    stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    sales: db.prepare('SELECT * FROM sales ORDER BY id').all(),
    purchases: db.prepare('SELECT * FROM purchase_invoices ORDER BY id').all(),
    cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
    audit: db.prepare('SELECT * FROM activity_logs ORDER BY id').all(),
  };
}

describe('product price management IPC', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    registerProductsIpc();
  });
  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);
  afterAll(() => {
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  it('excludes disabled products and variants and applies all active prices atomically', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const first = seed('PRICE-A', 100);
    const second = seed('PRICE-B');
    const disabledProduct = seed('PRICE-C', 100);
    const disabledVariant = seed('PRICE-D', 100);
    toggleProductActive(disabledProduct.productId, 0);
    toggleVariantActive(disabledVariant.variantId, 0);
    const list = await invoke<PriceRow[]>(admin, 'products:prices-list');
    expect(list.map((row) => row.variant_id)).toEqual([
      first.variantId,
      second.variantId,
    ]);
    const before = readSnapshot();
    const preview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      bulk,
    );
    expect(preview.total).toBe(2);
    expect(preview.changes.map((change) => change.after)).toEqual([
      { sell_price: 165, discount_price: 120 },
      { sell_price: 165, discount_price: null },
    ]);
    expect(readSnapshot()).toEqual(before);
    const result = await invoke<PricePreview>(admin, 'products:prices-apply', {
      command: bulk,
      token: preview.token,
    });
    expect(result.changes).toEqual(preview.changes);
    const after = readSnapshot();
    const expectedVariants = (
      before.variants as Array<Record<string, unknown>>
    ).map((row) => {
      if (row.id === first.variantId)
        return { ...row, sell_price: 165, discount_price: 120 };
      if (row.id === second.variantId)
        return { ...row, sell_price: 165, discount_price: null };
      return row;
    });
    expect(after.variants).toEqual(expectedVariants);
    expect(after.products).toEqual(before.products);
    expect(after.stock).toEqual(before.stock);
    expect(after.cash).toEqual(before.cash);
    expect(after.sales).toEqual(before.sales);
    expect(after.purchases).toEqual(before.purchases);
    const audit = getDb()
      .prepare(
        "SELECT entity_id, details FROM activity_logs WHERE action = 'variant_price_updated' ORDER BY id",
      )
      .all() as Array<{ entity_id: number; details: string }>;
    expect(audit.map((row) => row.entity_id)).toEqual([
      first.variantId,
      second.variantId,
    ]);
    expect(JSON.parse(audit[0].details)).toMatchObject({
      before: { sell_price: 145, discount_price: 100 },
      after: { sell_price: 165, discount_price: 120 },
    });
    await expect(
      invoke(admin, 'products:prices-apply', {
        command: bulk,
        token: preview.token,
      }),
    ).rejects.toThrow();
    expect(readSnapshot()).toEqual(after);
  });

  // ERP_PRICE_MANAGEMENT_V18
  it('limits bulk changes to the chosen category and excludes inactive items', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const a = createCategory({ name: 'Price scope A' });
    const b = createCategory({ name: 'Price scope B' });
    const first = seed('SCOPE-A1', 100, Number(a.id));
    const second = seed('SCOPE-A2', null, Number(a.id));
    const other = seed('SCOPE-B1', 100, Number(b.id));
    const noCategory = seed('SCOPE-NONE');
    const disabledProduct = seed('SCOPE-DP', 100, Number(a.id));
    const disabledVariant = seed('SCOPE-DV', 100, Number(a.id));
    toggleProductActive(disabledProduct.productId, 0);
    toggleVariantActive(disabledVariant.variantId, 0);
    const scoped = { ...bulk, category_id: Number(a.id) };
    const before = readSnapshot();
    const preview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      scoped,
    );
    expect(preview.total).toBe(2);
    expect(preview.changes.map((c) => c.row.variant_id)).toEqual([
      first.variantId,
      second.variantId,
    ]);
    expect(readSnapshot()).toEqual(before);
    await expect(
      invoke(admin, 'products:prices-apply', {
        command: { ...bulk, category_id: Number(b.id) },
        token: preview.token,
      }),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'products:prices-apply', {
        command: bulk,
        token: preview.token,
      }),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'products:prices-preview', {
        ...bulk,
        category_id: 999999999,
      }),
    ).rejects.toThrow();
    expect(readSnapshot()).toEqual(before);
    await invoke(admin, 'products:prices-apply', {
      command: scoped,
      token: preview.token,
    });
    const after = readSnapshot();
    expect(after.variants).toEqual(
      (before.variants as Array<Record<string, unknown>>).map((row) => {
        if (row.id === first.variantId)
          return { ...row, sell_price: 165, discount_price: 120 };
        if (row.id === second.variantId) return { ...row, sell_price: 165 };
        return row;
      }),
    );
    expect(after.stock).toEqual(before.stock);
    expect(after.cash).toEqual(before.cash);
    expect(after.sales).toEqual(before.sales);
    expect(after.purchases).toEqual(before.purchases);
    const uncategorized = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      { ...bulk, category_id: null },
    );
    expect(uncategorized.changes.map((c) => c.row.variant_id)).toEqual([
      noCategory.variantId,
    ]);
    const otherPreview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      { ...bulk, category_id: Number(b.id) },
    );
    expect(otherPreview.changes.map((c) => c.row.variant_id)).toEqual([
      other.variantId,
    ]);
    getDb()
      .prepare('UPDATE products SET category_id = ? WHERE id = ?')
      .run(b.id, first.productId);
    const moved = readSnapshot();
    await expect(
      invoke(admin, 'products:prices-apply', {
        command: { ...bulk, category_id: Number(b.id) },
        token: otherPreview.token,
      }),
    ).rejects.toThrow();
    expect(readSnapshot()).toEqual(moved);
  });

  it('requires authentication and permission; bulk changes require the actual admin role', async () => {
    const row = seed('PRICE-PERM', 100);
    const admin = client(findUserByUsername('admin')!.id);
    const user = createUser(
      'Price Editor',
      'price_editor',
      'Editor1234',
      'cashier',
    );
    const cashier = client(user.id);
    await expect(invoke(client(), 'products:prices-list')).rejects.toThrow();
    await expect(invoke(cashier, 'products:prices-list')).rejects.toThrow();
    const preview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      bulk,
    );
    const before = readSnapshot();
    await expect(
      invoke(cashier, 'products:prices-apply', {
        command: bulk,
        token: preview.token,
      }),
    ).rejects.toThrow();
    expect(readSnapshot()).toEqual(before);
    setUserPermissions(user.id, [
      ...getEffectiveUserPermissions(user.id),
      'products.manage',
    ]);
    await expect(
      invoke(cashier, 'products:prices-preview', bulk),
    ).rejects.toThrow();
    await expect(
      invoke(cashier, 'products:prices-apply', {
        command: bulk,
        token: preview.token,
      }),
    ).rejects.toThrow();
    const command: PriceCommand = {
      kind: 'single',
      variant_id: row.variantId,
      expected: { sell_price: 145, discount_price: 100 },
      next: { sell_price: 175, discount_price: null },
    };
    const single = await invoke<PricePreview>(
      cashier,
      'products:prices-preview',
      command,
    );
    await invoke(cashier, 'products:prices-apply', {
      command,
      token: single.token,
    });
    expect(
      await invoke<PriceRow[]>(admin, 'products:prices-list'),
    ).toMatchObject([{ sell_price: 175, discount_price: null }]);
  });

  it('rejects stale previews, disabled targets and invalid batches without changing data', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    const first = seed('PRICE-STALE', 100);
    seed('PRICE-OTHER', 100);
    const preview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      bulk,
    );
    toggleVariantActive(first.variantId, 0);
    const before = readSnapshot();
    await expect(
      invoke(admin, 'products:prices-apply', {
        command: bulk,
        token: preview.token,
      }),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'products:prices-preview', {
        ...bulk,
        direction: 'decrease',
        amount: 100,
      }),
    ).rejects.toThrow();
    await expect(
      invoke(admin, 'products:prices-preview', {
        kind: 'single',
        variant_id: first.variantId,
        expected: { sell_price: 145, discount_price: 100 },
        next: { sell_price: 200, discount_price: null },
      }),
    ).rejects.toThrow();
    expect(readSnapshot()).toEqual(before);
  });

  it('rolls back every price if audit creation fails', async () => {
    const admin = client(findUserByUsername('admin')!.id);
    seed('PRICE-AUDIT-A', 100);
    const second = seed('PRICE-AUDIT-B', 100);
    const preview = await invoke<PricePreview>(
      admin,
      'products:prices-preview',
      bulk,
    );
    const before = readSnapshot();
    const db = getDb();
    db.exec(
      `CREATE TRIGGER fail_price_audit BEFORE INSERT ON activity_logs WHEN NEW.action = 'variant_price_updated' AND NEW.entity_id = ${second.variantId} BEGIN SELECT RAISE(ABORT, 'Audit failed'); END;`,
    );
    try {
      await expect(
        invoke(admin, 'products:prices-apply', {
          command: bulk,
          token: preview.token,
        }),
      ).rejects.toThrow();
      expect(readSnapshot()).toEqual(before);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_price_audit');
    }
  });
});
