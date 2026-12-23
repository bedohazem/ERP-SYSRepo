import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import { EventEmitter } from 'node:events';

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { registerInventoryIpc } from '../../src/main/ipc/inventory.ipc';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { registerProductsIpc } from '../../src/main/ipc/products.ipc';
import {
  openCashShift,
  closeCashShift,
  getOpenCashShift,
  getCashShiftExpectedBalance,
  getCashShiftDetails,
} from '../../src/main/database/repositories/cash-shifts.repo';

import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createProduct,
  getVariantByBarcode,
} from '../../src/main/database/repositories/product.repo';
import {
  createUser,
  findUserByUsername,
  getEffectiveUserPermissions,
  setUserPermissions,
} from '../../src/main/database/repositories/user.repo';
import { registerActivityIpc } from '../../src/main/ipc/activity.ipc';
import { registerCashIpc } from '../../src/main/ipc/cash.ipc';
import { registerReportsIpc } from '../../src/main/ipc/reports.ipc';
import { startAuthSession } from '../../src/main/auth-session';

import { registerCustomersIpc } from '../../src/main/ipc/customers.ipc';

import { registerSuppliersIpc } from '../../src/main/ipc/suppliers.ipc';

import { registerPurchasesIpc } from '../../src/main/ipc/purchases.ipc';

import { registerLiabilitiesIpc } from '../../src/main/ipc/liabilities.ipc';
import { registerSalesIpc } from '../../src/main/ipc/sales.ipc';
import { protectSalesCostData } from '../../src/main/ipc/sales-cost-protection';
import { registerExpenseIpc } from '../../src/main/ipc/expense.ipc';
import { registerPromotionsIpc } from '../../src/main/ipc/promotions.ipc';
import { registerSettingsIpc } from '../../src/main/ipc/settings.ipc';

type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => any;

const handlers = new Map<string, Handler>();

function makeClient() {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
  });

  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;

  return {
    sender,
    event,
  };
}

async function invoke(
  event: IpcMainInvokeEvent,
  channel: string,
  ...args: any[]
) {
  const handler = handlers.get(channel);

  if (!handler) {
    throw new Error(`Missing handler: ${channel}`);
  }

  return handler(event, ...args);
}

describe('domain IPC session scope', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });

    registerCustomersIpc();
    registerSuppliersIpc();
    registerPurchasesIpc();
    registerProductsIpc();
    registerLiabilitiesIpc();
    registerInventoryIpc();
    registerActivityIpc();
    registerCashIpc();
    registerReportsIpc();
    registerSalesIpc();
    registerExpenseIpc();
    registerPromotionsIpc();
    registerSettingsIpc();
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

  it('records actual customer details before and after updates', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const customer = await invoke(event, 'customers:create', {
      name: 'Old Customer',
      phone: '01000000001',
      address: 'Old Address',
      credit_limit: 500,
      credit_days: 10,
    });

    await invoke(event, 'customers:update', {
      id: customer.id,
      name: 'New Customer',
      phone: '01000000002',
      address: 'New Address',
      credit_limit: 1500,
      credit_days: 20,
    });

    const row = getDb()
      .prepare(
        "SELECT details FROM activity_logs WHERE action = 'customer_updated' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(customer.id) as { details: string };

    const details = JSON.parse(row.details);

    expect(details.before.name).toBe('Old Customer');
    expect(details.after.name).toBe('New Customer');
    expect(details.before.phone).toBe('01000000001');
    expect(details.after.phone).toBe('01000000002');
    expect(details.before.address).toBe('Old Address');
    expect(details.after.address).toBe('New Address');
    expect(details.before.credit_limit).toBe(500);
    expect(details.after.credit_limit).toBe(1500);
    expect(details.before.credit_days).toBe(10);
    expect(details.after.credit_days).toBe(20);
  });

  it('records actual supplier details before and after updates', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const supplier = await invoke(event, 'suppliers:create', {
      name: 'Old Supplier',
      phone: '01000000001',
      credit_days: 15,
    });

    await invoke(event, 'suppliers:update', {
      id: supplier.id,
      name: 'New Supplier',
      phone: '01000000002',
      credit_days: 30,
    });

    const row = getDb()
      .prepare(
        "SELECT details FROM activity_logs WHERE action = 'supplier_updated' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(supplier.id) as { details: string };

    const details = JSON.parse(row.details);

    expect(details.before.name).toBe('Old Supplier');
    expect(details.after.name).toBe('New Supplier');
    expect(details.before.phone).toBe('01000000001');
    expect(details.after.phone).toBe('01000000002');
    expect(details.before.credit_days).toBe(15);
    expect(details.after.credit_days).toBe(30);
  });

  it('records catalog snapshots before and after changes', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const category = await invoke(event, 'products:create-category', {
      name: 'Audit Category Before',
      description: 'Before',
    });

    expect(category.success).toBe(true);

    const variantInput = {
      barcode: 'AUDIT-CATALOG-001',
      size: 'M',
      color: 'Black',
      buy_price: 100,
      sell_price: 150,
      discount_price: 140,
      min_stock: 2,
      opening_qty: 0,
    };

    const product = await invoke(event, 'products:create', {
      name: 'Audit Product Before',
      category_id: category.id,
      description: 'Old description',
      variants: [variantInput],
    });

    expect(product.success).toBe(true);

    const variants = await invoke(event, 'products:get-variants', {
      productId: product.productId,
      includeInactive: true,
    });

    const variantId = Number(variants[0].id);

    function getAudit(action: string, id: number) {
      const row = getDb()
        .prepare(
          'SELECT details FROM activity_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(action, id) as { details: string };

      expect(row).toBeTruthy();

      return JSON.parse(row.details);
    }

    const categoryUpdate = await invoke(event, 'products:update-category', {
      id: category.id,
      name: 'Audit Category After',
      description: 'After',
    });

    expect(categoryUpdate.success).toBe(true);

    const categoryAudit = getAudit('category_updated', category.id);

    expect(categoryAudit.before.name).toBe('Audit Category Before');
    expect(categoryAudit.after.name).toBe('Audit Category After');

    const productUpdate = await invoke(event, 'products:update', {
      id: product.productId,
      name: 'Audit Product After',
      category_id: category.id,
      description: 'New description',
      variants: [
        {
          ...variantInput,
          id: variantId,
          sell_price: 200,
          discount_price: 180,
          min_stock: 5,
        },
      ],
    });

    expect(productUpdate.success).toBe(true);

    const productAudit = getAudit('product_updated', product.productId);

    expect(productAudit.before.name).toBe('Audit Product Before');
    expect(productAudit.after.name).toBe('Audit Product After');
    expect(productAudit.before.description).toBe('Old description');
    expect(productAudit.after.description).toBe('New description');

    const nestedAudit = getAudit('variant_updated', variantId);

    expect(nestedAudit.before.sell_price).toBe(150);
    expect(nestedAudit.after.sell_price).toBe(200);
    expect(nestedAudit.before.discount_price).toBe(140);
    expect(nestedAudit.after.discount_price).toBe(180);
    expect(nestedAudit.before.min_stock).toBe(2);
    expect(nestedAudit.after.min_stock).toBe(5);

    const standaloneUpdate = await invoke(event, 'products:update-variant', {
      ...variantInput,
      id: variantId,
      barcode: 'AUDIT-CATALOG-002',
      buy_price: 120,
      sell_price: 220,
      discount_price: 210,
    });

    expect(standaloneUpdate.success).toBe(true);

    const standaloneAudit = getAudit('variant_updated', variantId);

    expect(standaloneAudit.before.barcode).toBe('AUDIT-CATALOG-001');
    expect(standaloneAudit.after.barcode).toBe('AUDIT-CATALOG-002');
    expect(standaloneAudit.before.buy_price).toBe(100);
    expect(standaloneAudit.after.buy_price).toBe(120);
    expect(standaloneAudit.before.sell_price).toBe(200);
    expect(standaloneAudit.after.sell_price).toBe(220);
  });

  it('records promotion creation and changes using persisted snapshots', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const product = await invoke(event, 'products:create', {
      name: 'Promotion Audit Product',
      variants: [
        {
          barcode: 'PROMOTION-AUDIT-001',
          size: 'M',
          color: 'Black',
          buy_price: 100,
          sell_price: 200,
          min_stock: 0,
          opening_qty: 0,
        },
      ],
    });

    expect(product.success).toBe(true);

    const promotion = await invoke(event, 'promotions:create', {
      name: 'Old Promotion',
      type: 'percent',
      value: 10,
      scope_type: 'all',
      duration_hours: 24,
    });

    expect(promotion.success).toBe(true);

    const id = promotion.promotionId;

    function getAudit(action: string) {
      const row = getDb()
        .prepare(
          'SELECT details FROM activity_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(action, id) as { details: string };

      expect(row).toBeTruthy();

      return JSON.parse(row.details);
    }

    const created = getAudit('promotion_created');

    expect(created.name).toBe('Old Promotion');
    expect(created.value).toBe(10);
    expect(created.duration_hours).toBe(24);
    expect(created.scope_type).toBe('all');

    const updated = await invoke(event, 'promotions:update', {
      id,
      name: 'New Promotion',
      type: 'fixed_per_item',
      value: 25,
      scope_type: 'products',
      product_ids: [product.productId],
      duration_hours: 48,
    });

    expect(updated.success).toBe(true);

    const audit = getAudit('promotion_updated');

    expect(audit.before.name).toBe('Old Promotion');
    expect(audit.after.name).toBe('New Promotion');
    expect(audit.before.type).toBe('percent');
    expect(audit.after.type).toBe('fixed_per_item');
    expect(audit.before.value).toBe(10);
    expect(audit.after.value).toBe(25);
    expect(audit.before.duration_hours).toBe(24);
    expect(audit.after.duration_hours).toBe(48);
    expect(audit.before.scope_type).toBe('all');
    expect(audit.after.scope_type).toBe('products');

    expect(audit.after.products).toEqual([
      {
        product_id: product.productId,
        product_name: 'Promotion Audit Product',
      },
    ]);

    const activated = await invoke(event, 'promotions:toggle', {
      id,
      is_active: 1,
    });

    expect(activated.success).toBe(true);

    const activeAudit = getAudit('promotion_activated');

    expect(activeAudit.before.is_active).toBe(0);
    expect(activeAudit.after.is_active).toBe(1);
    expect(activeAudit.after.ends_at).toBeGreaterThan(Date.now());

    const deactivated = await invoke(event, 'promotions:toggle', {
      id,
      is_active: 0,
    });

    expect(deactivated.success).toBe(true);

    const inactiveAudit = getAudit('promotion_deactivated');

    expect(inactiveAudit.before.is_active).toBe(1);
    expect(inactiveAudit.after.is_active).toBe(0);
    expect(inactiveAudit.after.ends_at).toBeNull();
  });

  it('records salesperson changes and monthly target snapshots', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const seller = await invoke(event, 'salespeople:create', {
      name: 'Old Seller',
    });

    const id = seller.id;

    const getAudit = (action: string) => {
      const row = getDb()
        .prepare(
          'SELECT details FROM activity_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(action, id) as { details: string };

      return JSON.parse(row.details);
    };

    expect(getAudit('salesperson_created').name).toBe('Old Seller');

    await invoke(event, 'salespeople:update', {
      id,
      name: 'New Seller',
    });

    const edited = getAudit('salesperson_updated');

    expect(edited.before.name).toBe('Old Seller');
    expect(edited.after.name).toBe('New Seller');

    await invoke(event, 'salespeople:set-target', {
      salesperson_id: id,
      month: '2026-01',
      target_amount: 5000,
    });

    const firstTarget = getAudit('salesperson_target_updated');

    expect(firstTarget.before.target_amount).toBeNull();
    expect(firstTarget.after.target_amount).toBe(5000);

    await invoke(event, 'salespeople:set-target', {
      salesperson_id: id,
      month: '2026-01',
      target_amount: 7500,
    });

    const target = getAudit('salesperson_target_updated');

    expect(target.before.target_amount).toBe(5000);
    expect(target.after.target_amount).toBe(7500);
    expect(target.after.salesperson_name).toBe('New Seller');

    await invoke(event, 'salespeople:set-active', {
      id,
      is_active: false,
    });

    const disabled = getAudit('salesperson_deactivated');

    expect(disabled.before.is_active).toBe(1);
    expect(disabled.after.is_active).toBe(0);
  });

  it('preserves payment and purchase order audit snapshots', async () => {
    const admin = findUserByUsername('admin')!;
    const { event } = makeClient();

    startAuthSession(event, admin.id);

    openCashShift({
      opened_by: admin.id,
      opening_counted_amount: 0,
    });

    createProduct({
      name: 'Financial Audit Product',
      category_id: null,
      variants: [
        {
          barcode: 'FIN-AUDIT-001',
          size: 'M',
          color: 'Black',
          buy_price: 50,
          sell_price: 100,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('FIN-AUDIT-001') as any;

    const customer = await invoke(event, 'customers:create', {
      name: 'Financial Audit Customer',
      credit_limit: 1000,
    });

    const sale = await invoke(event, 'sales:create', {
      customer_id: customer.id,
      promotion_ids: [],
      sub_total: 200,
      discount_value: 0,
      grand_total: 200,
      paid: 100,
      remaining_amount: 100,
      payment_status: 'partial',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 100,
        },
      ],
    });

    expect(sale.success).toBe(true);

    function getAudit(action: string, id: number) {
      const row = getDb()
        .prepare(
          'SELECT details FROM activity_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(action, id) as { details: string };

      expect(row).toBeTruthy();

      return JSON.parse(row.details);
    }

    const payment = await invoke(event, 'customers:record-payment', {
      customer_id: customer.id,
      sale_id: sale.saleId,
      amount: 30,
      payment_method: 'cash',
    });

    expect(payment.ok).toBe(true);

    const changed = await invoke(event, 'customers:update-payment', {
      batch_id: payment.payment_batch_id,
      amount: 40,
      payment_method: 'cash',
    });

    expect(changed.success).toBe(true);

    const customerAudit = getAudit(
      'customer_payment_updated',
      payment.payment_batch_id,
    );

    expect(customerAudit.before.amount).toBe(30);
    expect(customerAudit.after.amount).toBe(40);
    expect(customerAudit.before.allocations[0].amount).toBe(30);
    expect(customerAudit.after.allocations[0].amount).toBe(40);

    const customerCancelled = await invoke(event, 'customers:cancel-payment', {
      batch_id: changed.batch_id,
    });

    expect(customerCancelled.success).toBe(true);

    const customerCancelAudit = getAudit(
      'customer_payment_cancelled',
      changed.batch_id,
    );

    expect(customerCancelAudit.before.status).toBe('active');
    expect(customerCancelAudit.after.status).toBe('cancelled');

    const supplier = await invoke(event, 'suppliers:create', {
      name: 'Financial Audit Supplier',
    });

    const order = await invoke(event, 'purchases:orders:create', {
      supplier_id: supplier.id,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 2,
          unit_cost: 50,
        },
      ],
    });

    const orderId = order.purchase_order_id;

    const orderCreatedAudit = getAudit('purchase_order_created', orderId);

    expect(orderCreatedAudit.items[0].quantity).toBe(2);

    await invoke(event, 'purchases:orders:update', {
      purchase_order_id: orderId,
      supplier_id: supplier.id,
      items: [
        {
          variant_id: variant.variant_id,
          quantity: 3,
          unit_cost: 50,
        },
      ],
    });

    const orderAudit = getAudit('purchase_order_updated', orderId);

    expect(orderAudit.before.items[0].quantity).toBe(2);
    expect(orderAudit.after.items[0].quantity).toBe(3);
    expect(orderAudit.before.order.total_amount).toBe(100);
    expect(orderAudit.after.order.total_amount).toBe(150);

    await invoke(event, 'purchases:orders:mark-ordered', {
      purchase_order_id: orderId,
    });

    const orderedAudit = getAudit('purchase_order_ordered', orderId);

    expect(orderedAudit.before.order.status).toBe('draft');
    expect(orderedAudit.after.order.status).toBe('ordered');

    const received = await invoke(event, 'purchases:orders:receive', {
      purchase_order_id: orderId,
      paid_amount: 0,
      payment_method: 'cash',
    });

    const receivedAudit = getAudit('purchase_order_received', orderId);

    expect(receivedAudit.before.order.status).toBe('ordered');
    expect(receivedAudit.after.order.status).toBe('received');

    const supplierPayment = await invoke(event, 'suppliers:record-payment', {
      supplier_id: supplier.id,
      purchase_id: received.purchaseId,
      amount: 25,
      payment_method: 'cash',
    });

    expect(supplierPayment.ok).toBe(true);

    const supplierChanged = await invoke(event, 'suppliers:update-payment', {
      batch_id: supplierPayment.payment_batch_id,
      amount: 35,
      payment_method: 'cash',
      reason: 'Audit regression test',
    });

    expect(supplierChanged.success, supplierChanged.message).toBe(true);

    const supplierAudit = getAudit(
      'supplier_payment_updated',
      supplierPayment.payment_batch_id,
    );

    expect(supplierAudit.before.amount).toBe(25);
    expect(supplierAudit.after.amount).toBe(35);
    expect(supplierAudit.before.cash_amount).toBe(25);
    expect(supplierAudit.after.cash_amount).toBe(35);

    const supplierCancelled = await invoke(event, 'suppliers:cancel-payment', {
      batch_id: supplierChanged.batch_id,
    });

    expect(supplierCancelled.success).toBe(true);

    const supplierCancelAudit = getAudit(
      'supplier_payment_cancelled',
      supplierChanged.batch_id,
    );

    expect(supplierCancelAudit.before.status).toBe('active');
    expect(supplierCancelAudit.after.status).toBe('cancelled');
    expect(supplierCancelAudit.cancelled_cash_amount).toBe(35);
  });

  it('requires login for customer reads', async () => {
    const { event } = makeClient();

    await expect(invoke(event, 'customers:list')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'customers:list-page', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'customers:search', '')).rejects.toThrow(
      'سجل الدخول أولًا',
    );
  });

  it('allows sales users to read active salespeople but only admins can manage them', async () => {
    const admin = findUserByUsername('admin')!;

    const cashier = createUser(
      'Sales Cashier',
      'sales_cashier',
      'Cashier5678',
      'cashier',
    );

    const adminClient = makeClient();

    startAuthSession(adminClient.event, admin.id);

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    const created = await invoke(
      adminClient.event,

      'salespeople:create',

      {
        name: 'Seller One',
      },
    );

    expect(created.name).toBe('Seller One');

    const active = await invoke(
      cashierClient.event,

      'salespeople:list-active',
    );

    expect(active.some((row: any) => row.id === created.id)).toBe(true);

    await expect(
      invoke(
        cashierClient.event,

        'salespeople:create',

        {
          name: 'Blocked Seller',
        },
      ),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    await invoke(
      adminClient.event,

      'salespeople:set-active',

      {
        id: created.id,

        is_active: false,
      },
    );

    const activeAfter = await invoke(
      cashierClient.event,

      'salespeople:list-active',
    );

    expect(activeAfter.some((row: any) => row.id === created.id)).toBe(false);

    const all = await invoke(
      adminClient.event,

      'salespeople:list',
    );

    expect(
      all.some(
        (row: any) => row.id === created.id && Number(row.is_active) === 0,
      ),
    ).toBe(true);
  });

  it('allows cashiers to read customers', async () => {
    const cashier = createUser(
      'Customer Cashier',
      'customer_cashier',
      'Cashier5678',
      'cashier',
    );

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const result = await invoke(event, 'customers:list-page', {});

    expect(Array.isArray(result.rows)).toBe(true);
  });

  it('blocks cashiers from domains without the required permissions', async () => {
    const cashier = createUser(
      'Blocked Domain Cashier',
      'blocked_domain_cashier',
      'Cashier5678',
      'cashier',
    );

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    await expect(invoke(event, 'suppliers:list', '')).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(invoke(event, 'purchases:list', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(invoke(event, 'liabilities:list', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(invoke(event, 'inventory:list-page', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(invoke(event, 'inventory:movements', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(
      invoke(event, 'inventory:adjust-stock', {
        variant_id: 1,
        target_stock: 10,
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(invoke(event, 'activity:list', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );
  });

  it('allows admins to read admin-only domains', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const suppliers = await invoke(event, 'suppliers:list', '');

    const purchases = await invoke(event, 'purchases:list', {});

    const liabilities = await invoke(event, 'liabilities:list', {});

    const inventory = await invoke(event, 'inventory:list-page', {});

    const activity = await invoke(event, 'activity:list', {});

    expect(Array.isArray(suppliers)).toBe(true);

    expect(Array.isArray(purchases.rows)).toBe(true);

    expect(Number.isFinite(Number(purchases.total))).toBe(true);

    expect(Array.isArray(liabilities)).toBe(true);

    expect(Array.isArray(inventory.rows)).toBe(true);

    expect(Number.isFinite(Number(inventory.total))).toBe(true);

    expect(Array.isArray(activity.rows)).toBe(true);

    expect(Number.isFinite(Number(activity.total))).toBe(true);
  });

  it('blocks cashier writes without the required domain permissions', async () => {
    const cashier = createUser(
      'Write Blocked Cashier',
      'write_blocked_cashier',
      'Cashier5678',
      'cashier',
    );

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    await expect(
      invoke(event, 'suppliers:create', {
        name: 'Unauthorized Supplier',
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(
      invoke(event, 'purchases:create', {
        supplier_id: 1,
        items: [],
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    /*
     * عمليات التصحيح الحساسة
     * تظل True Admin Only.
     */
    await expect(
      invoke(event, 'purchases:update', {
        purchase_id: 1,
      }),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    await expect(
      invoke(event, 'purchases:returns:update', {
        return_id: 1,
      }),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    await expect(
      invoke(event, 'purchases:returns:cancel', {
        return_id: 1,
      }),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');
  });

  it('strictly validates purchase and liability read filters', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const invalidReads: Array<[string, ...any[]]> = [
      ['liabilities:list', { search: 123 }],

      ['liabilities:list', { status: 'unknown' }],

      ['liabilities:list-page', { limit: 0 }],

      ['liabilities:list-page', { offset: -1 }],

      [
        'liabilities:summary',
        {
          date_from: '2026-02-30',
        },
      ],

      [
        'liabilities:summary',
        {
          date_from: '2026-10-10',
          date_to: '2026-10-09',
        },
      ],

      ['purchases:list', { search: 123 }],

      ['purchases:list', { payment_filter: 'partial' }],

      ['purchases:list', { limit: 0 }],

      ['purchases:list', { offset: -1 }],

      ['purchases:returns:list', { search: 123 }],

      ['purchases:returns:list', { limit: 0 }],

      ['purchases:returns:list', { offset: -1 }],

      [
        'purchases:reorder-suggestions',
        {
          categoryId: 0,
        },
      ],

      [
        'purchases:reorder-suggestions',
        {
          targetDays: 6,
        },
      ],

      [
        'purchases:reorder-suggestions',
        {
          targetDays: 91,
        },
      ],
    ];

    for (const [channel, ...args] of invalidReads) {
      await expect(invoke(event, channel, ...args)).rejects.toThrow();
    }
  });

  it('requires login for sales reads', async () => {
    const { event } = makeClient();

    await expect(
      invoke(event, 'sales:search-variants', 'shirt'),
    ).rejects.toThrow('سجل الدخول أولًا');

    await expect(
      invoke(event, 'sales:get-variant-by-barcode', '123'),
    ).rejects.toThrow('سجل الدخول أولًا');

    await expect(invoke(event, 'sales:list', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:list-returns', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:list-exchanges', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:get-receipt', 1)).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:current-state', 1)).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:return-history', 1)).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:exchange-state', 1)).rejects.toThrow(
      'سجل الدخول أولًا',
    );
  });

  it('requires login for held sales operations', async () => {
    const { event } = makeClient();

    await expect(
      invoke(event, 'sales:hold', {
        items: [
          {
            variant_id: 1,
            quantity: 1,
          },
        ],
      }),
    ).rejects.toThrow('سجل الدخول أولًا');

    await expect(invoke(event, 'sales:list-held')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'sales:get-held', 1)).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(
      invoke(event, 'sales:delete-held', {
        held_sale_id: 1,
        mode: 'discarded',
      }),
    ).rejects.toThrow('سجل الدخول أولًا');
  });

  it('rejects malformed sales payloads before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'sales:create', {
        payment_method: 'unknown_method',

        items: [
          {
            variant_id: 1,

            product_name: 'Invalid Sale Item',

            quantity: 1,

            unit_price: 10,
          },
        ],
      }),
    ).rejects.toThrow('طريقة دفع فاتورة البيع غير صحيح');

    /*
     * Number(true) = 1
     * فلا نسمح للـBoolean
     * أن يتحول إلى كمية بيع.
     */
    await expect(
      invoke(event, 'sales:create', {
        payment_method: 'cash',

        items: [
          {
            variant_id: 1,

            product_name: 'Invalid Quantity',

            quantity: true,

            unit_price: 10,
          },
        ],
      }),
    ).rejects.toThrow('كمية صنف البيع غير صحيح');

    await expect(
      invoke(event, 'sales:hold', {
        items: [
          {
            variant_id: true,

            quantity: 1,
          },
        ],
      }),
    ).rejects.toThrow('رقم صنف الفاتورة المعلقة غير صحيح');

    await expect(
      invoke(event, 'sales:delete-held', {
        held_sale_id: 1,

        mode: 'invalid-mode',
      }),
    ).rejects.toThrow('وضع حذف الفاتورة المعلقة غير صحيح');

    await expect(invoke(event, 'sales:get-receipt', true)).rejects.toThrow(
      'رقم فاتورة البيع غير صحيح',
    );
  });

  it('protects return and exchange update IPC inputs', async () => {
    const admin = findUserByUsername('admin')!;

    const anonymous = makeClient();

    await expect(
      invoke(anonymous.event, 'sales:update-return', { return_id: 1 }),
    ).rejects.toThrow();

    const client = makeClient();

    startAuthSession(client.event, admin.id);

    const invalidReturn = await invoke(client.event, 'sales:update-return', {
      return_id: true,
      edit_reason: 'Test',
      items: [],
    });

    expect(invalidReturn.success).toBe(false);

    const invalidExchange = await invoke(
      client.event,
      'sales:update-exchange',
      {
        exchange_id: true,
        edit_reason: 'Test',
        items: [],
      },
    );

    expect(invalidExchange.success).toBe(false);
  });

  it('protects return and exchange correction previews', async () => {
    const anonymous = makeClient();

    await expect(
      invoke(anonymous.event, 'sales:preview-return-update', {
        return_id: 1,
        edit_reason: 'Unauthorized preview',
        items: [],
      }),
    ).rejects.toThrow();

    await expect(
      invoke(anonymous.event, 'sales:preview-exchange-update', {
        exchange_id: 1,
        edit_reason: 'Unauthorized preview',
        items: [],
      }),
    ).rejects.toThrow();

    const admin = findUserByUsername('admin')!;
    const client = makeClient();

    startAuthSession(client.event, admin.id);

    await expect(
      invoke(client.event, 'sales:preview-return-update', {
        return_id: true,
        edit_reason: 'Invalid return identifier',
        items: [],
      }),
    ).rejects.toThrow();

    await expect(
      invoke(client.event, 'sales:preview-exchange-update', {
        exchange_id: true,
        edit_reason: 'Invalid exchange identifier',
        items: [],
      }),
    ).rejects.toThrow();
  });
  it('enforces real admin approval for an aged sale return update', async () => {
    const db = getDb();

    const cashier = createUser(
      'Correction Cashier',
      'correction_approval_cashier',
      'Cashier5678',
      'cashier',
    );

    const approver = createUser(
      'Correction Approver',
      'correction_approval_admin',
      'Admin1234',
      'admin',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),
      'sales.returns',
    ]);

    openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    createProduct({
      name: 'Correction Approval Product',
      category_id: null,
      variants: [
        {
          barcode: 'CORRECTION-APPROVAL-001',
          size: 'M',
          color: 'Black',
          buy_price: 50,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('CORRECTION-APPROVAL-001') as any;

    const client = makeClient();
    startAuthSession(client.event, cashier.id);

    const sale = await invoke(client.event, 'sales:create', {
      customer_id: null,
      promotion_ids: [],
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      paid: 300,
      remaining_amount: 0,
      payment_status: 'paid',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.success).toBe(true);

    const receipt = await invoke(
      client.event,
      'sales:get-receipt',
      sale.saleId,
    );

    const item = {
      sale_item_id: Number(receipt.items[0].id),
      variant_id: Number(variant.variant_id),
      quantity: 1,
    };

    const original = await invoke(client.event, 'sales:return', {
      original_sale_id: sale.saleId,
      refund_payment_method: 'store_cash',
      items: [item],
    });

    expect(Number(original.returnId)).toBeGreaterThan(0);
    expect(Number(original.returnId)).toBeGreaterThan(0);

    // ERP_CORRECTION_HARDENING_V15: cashier account privacy - returns.
    const cashierReturnBefore = {
      returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    };

    const cashierReturnPreview = await invoke(
      client.event,
      'sales:preview-return-update',
      {
        return_id: original.returnId,
        edit_reason: 'Check cashier privacy',
        refund_payment_method: 'store_cash',
        items: [item],
      },
    );

    expect(cashierReturnPreview.cash_accounts.length).toBeGreaterThan(0);

    for (const account of cashierReturnPreview.cash_accounts) {
      expect(Object.keys(account).sort()).toEqual(['account', 'delta']);
    }

    expect({
      returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    }).toEqual(cashierReturnBefore);

    // جعل المرتجع قديمًا داخل قاعدة الاختبارات فقط.
    db.prepare(
      "UPDATE sale_returns SET created_at = datetime('now', '-25 hours') WHERE id = ?",
    ).run(original.returnId);

    const snapshot = () => ({
      returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),
      items: db.prepare('SELECT * FROM sale_return_items ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
      audits: db
        .prepare(
          "SELECT * FROM activity_logs WHERE action = 'sale_return_updated' ORDER BY id",
        )
        .all(),
    });

    const before = snapshot();

    const payload = {
      return_id: original.returnId,
      edit_reason: 'Approved return correction test',
      reason: 'Corrected return details',
      refund_payment_method: 'store_cash',
      items: [item],
    };

    // الحالة الأولى: بدون اعتماد.
    const missing = await invoke(client.event, 'sales:update-return', payload);

    expect(missing.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // الحالة الثانية: كلمة مرور مدير خاطئة.
    const wrong = await invoke(client.event, 'sales:update-return', {
      ...payload,
      admin_username: 'correction_approval_admin',
      admin_password: 'wrong-password',
    });

    expect(wrong.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // الحالة الثالثة: اعتماد مدير صحيح.
    const approved = await invoke(client.event, 'sales:update-return', {
      ...payload,
      admin_username: 'correction_approval_admin',
      admin_password: 'Admin1234',
    });

    expect(approved.success, approved.message).toBe(true);

    expect(Number(approved.returnId)).not.toBe(Number(original.returnId));

    const previous = db
      .prepare(
        'SELECT cancelled_at, replacement_return_id FROM sale_returns WHERE id = ?',
      )
      .get(original.returnId) as any;

    expect(previous.cancelled_at).toBeTruthy();

    expect(Number(previous.replacement_return_id)).toBe(
      Number(approved.returnId),
    );

    // التحقق من سجل التعديل والاعتماد.
    // SHIFT_RETURN_CORRECTION_REGRESSION
    const returnShift = db
      .prepare('SELECT shift_id FROM sales WHERE id = ?')
      .get(sale.saleId) as { shift_id: number };

    const returnReviewer = makeClient();
    startAuthSession(returnReviewer.event, approver.id);

    const returnShiftDetails = await invoke(
      returnReviewer.event,
      'cash-shifts:details',
      returnShift.shift_id,
    );

    expect(Number(returnShiftDetails.operations_summary.returns_count)).toBe(1);
    expect(Number(returnShiftDetails.operations_summary.returns_total)).toBe(
      150,
    );
    expect(
      Number(returnShiftDetails.operations_summary.returns_cash_refund),
    ).toBe(150);
    expect(Number(returnShiftDetails.sales_summary.net_sales)).toBe(150);

    const returnCorrectionEvent = returnShiftDetails.timeline.find(
      (entry: any) =>
        entry.action === 'sale_return_updated' &&
        Number(entry.entity_id) === Number(approved.returnId),
    );

    expect(returnCorrectionEvent).toBeTruthy();
    expect(returnCorrectionEvent.approved_by_name).toBe(approver.name);

    const audit = db
      .prepare(
        "SELECT * FROM activity_logs WHERE action = 'sale_return_updated' ORDER BY id DESC LIMIT 1",
      )
      .get() as Record<string, any> | undefined;

    expect(audit).toBeTruthy();

    const details = JSON.parse(String(audit!.details));

    expect(Number(details.previous_id)).toBe(Number(original.returnId));

    expect(Number(details.replacement_id)).toBe(Number(approved.returnId));

    expect(Number(audit!.approved_by ?? details.approved_by)).toBe(approver.id);
  });
  it('preserves two shifts when correcting an aged sale return', async () => {
    const db = getDb();

    const cashier = createUser(
      'Correction Cashier',
      'correction_approval_cashier',
      'Cashier5678',
      'cashier',
    );

    const approver = createUser(
      'Correction Approver',
      'correction_approval_admin',
      'Admin1234',
      'admin',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),
      'sales.returns',
    ]);

    openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    createProduct({
      name: 'Correction Approval Product',
      category_id: null,
      variants: [
        {
          barcode: 'CORRECTION-APPROVAL-001',
          size: 'M',
          color: 'Black',
          buy_price: 50,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('CORRECTION-APPROVAL-001') as any;

    const client = makeClient();
    startAuthSession(client.event, cashier.id);

    const sale = await invoke(client.event, 'sales:create', {
      customer_id: null,
      promotion_ids: [],
      sub_total: 300,
      discount_value: 0,
      grand_total: 300,
      paid: 300,
      remaining_amount: 0,
      payment_status: 'paid',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: variant.variant_id,
          product_name: variant.product_name,
          barcode: variant.barcode,
          size: variant.size,
          color: variant.color,
          quantity: 2,
          unit_price: 150,
        },
      ],
    });

    expect(sale.success).toBe(true);

    const receipt = await invoke(
      client.event,
      'sales:get-receipt',
      sale.saleId,
    );

    const item = {
      sale_item_id: Number(receipt.items[0].id),
      variant_id: Number(variant.variant_id),
      quantity: 1,
    };

    const original = await invoke(client.event, 'sales:return', {
      original_sale_id: sale.saleId,
      refund_payment_method: 'store_cash',
      items: [item],
    });

    expect(Number(original.returnId)).toBeGreaterThan(0);
    expect(Number(original.returnId)).toBeGreaterThan(0);

    // جعل المرتجع قديمًا داخل قاعدة الاختبارات فقط.
    db.prepare(
      "UPDATE sale_returns SET created_at = datetime('now', '-25 hours') WHERE id = ?",
    ).run(original.returnId);

    const snapshot = () => ({
      returns: db.prepare('SELECT * FROM sale_returns ORDER BY id').all(),
      items: db.prepare('SELECT * FROM sale_return_items ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
      audits: db
        .prepare(
          "SELECT * FROM activity_logs WHERE action = 'sale_return_updated' ORDER BY id",
        )
        .all(),
    });

    // CROSS_SHIFT_CORRECTION_SETUP
    const crossOriginalShift = getOpenCashShift();

    expect(crossOriginalShift).toBeTruthy();

    const crossOldBefore = getCashShiftDetails(crossOriginalShift!.id);

    const crossClosingAmount = Number(
      getCashShiftExpectedBalance(crossOriginalShift!.id)
        .expected_closing_amount,
    );

    expect(crossClosingAmount).toBeGreaterThanOrEqual(0);

    closeCashShift({
      shift_id: crossOriginalShift!.id,
      closing_counted_amount: crossClosingAmount,
      left_for_next_shift: crossClosingAmount,
      closed_by: cashier.id,
    });

    const crossNewShift = openCashShift({
      opening_counted_amount: crossClosingAmount,
      opened_by: approver.id,
    });

    expect(crossNewShift.id).not.toBe(crossOriginalShift!.id);

    // CROSS_DATE_REPORT_REGRESSION
    // Simulate an original shift belonging to the previous business day.
    const currentReportDay = (
      db
        .prepare('SELECT business_date AS day FROM cash_shifts WHERE id = ?')
        .get(crossNewShift.id) as { day: string }
    ).day;

    const previousReportDay = (
      db.prepare("SELECT date(?, '-1 day') AS day").get(currentReportDay) as {
        day: string;
      }
    ).day;

    expect(previousReportDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    db.prepare('UPDATE cash_shifts SET business_date = ? WHERE id = ?').run(
      previousReportDay,
      crossOriginalShift!.id,
    );

    const historicalReportBefore = getReportsSummary({
      date_from: previousReportDay,
      date_to: previousReportDay,
    });

    const currentDayReportBefore = getReportsSummary({
      date_from: currentReportDay,
      date_to: currentReportDay,
    });
    const crossManagerClient = makeClient();
    startAuthSession(crossManagerClient.event, approver.id);

    const before = snapshot();

    const payload = {
      return_id: original.returnId,
      edit_reason: 'Approved return correction test',
      reason: 'Corrected return details',
      refund_payment_method: 'store_cash',
      items: [item],
    };

    // الحالة الأولى: بدون اعتماد.
    const missing = await invoke(
      crossManagerClient.event,
      'sales:update-return',
      payload,
    );

    expect(missing.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // الحالة الثانية: كلمة مرور مدير خاطئة.
    const wrong = await invoke(
      crossManagerClient.event,
      'sales:update-return',
      {
        ...payload,
        admin_username: 'correction_approval_admin',
        admin_password: 'wrong-password',
      },
    );

    expect(wrong.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // الحالة الثالثة: اعتماد مدير صحيح.
    const approved = await invoke(
      crossManagerClient.event,
      'sales:update-return',
      {
        ...payload,
        admin_username: 'correction_approval_admin',
        admin_password: 'Admin1234',
      },
    );

    expect(approved.success, approved.message).toBe(true);

    expect(Number(approved.returnId)).not.toBe(Number(original.returnId));

    const previous = db
      .prepare(
        'SELECT cancelled_at, replacement_return_id FROM sale_returns WHERE id = ?',
      )
      .get(original.returnId) as any;

    expect(previous.cancelled_at).toBeTruthy();

    expect(Number(previous.replacement_return_id)).toBe(
      Number(approved.returnId),
    );

    // التحقق من سجل التعديل والاعتماد.
    // CROSS_SHIFT_CORRECTION_ASSERTIONS
    // CROSS_DATE_REPORT_ASSERTIONS
    // CURRENT_DAY_RETURN_REPORT_REGRESSION
    const currentDayReportAfter = getReportsSummary({
      date_from: currentReportDay,
      date_to: currentReportDay,
    });

    const getCurrentDayCashierNetSales = (
      report: ReturnType<typeof getReportsSummary>,
    ) => {
      expect(Array.isArray(report.cashierSales)).toBe(true);

      return report.cashierSales.reduce(
        (sum, row) => sum + Number(row.net_sales || 0),
        0,
      );
    };

    const currentDayNetBefore = getCurrentDayCashierNetSales(
      currentDayReportBefore,
    );

    const currentDayNetAfter = getCurrentDayCashierNetSales(
      currentDayReportAfter,
    );

    // Cancelling and recreating the same-value operation
    // must not generate new net sales in the correction day.
    expect(currentDayNetAfter).toBeCloseTo(currentDayNetBefore, 2);

    const historicalReportAfter = getReportsSummary({
      date_from: previousReportDay,
      date_to: previousReportDay,
    });

    // A correction in the new shift must not rewrite
    // the previous business day's financial report.
    // Compare all historical report fields, excluding only
    // cumulative gross cash movement turnover.
    const stableHistoricalReport = (report: typeof historicalReportBefore) => ({
      ...report,
      cashAccounts: report.cashAccounts.map((account) => {
        const stable: Record<string, unknown> = { ...account };
        delete stable.total_in;
        delete stable.total_out;
        return stable;
      }),
    });

    expect(stableHistoricalReport(historicalReportAfter)).toEqual(
      stableHistoricalReport(historicalReportBefore),
    );

    // Reversal and replacement can increase gross movements,
    // but their net cash effect must remain zero.
    expect(historicalReportAfter.cashAccounts.length).toBe(
      historicalReportBefore.cashAccounts.length,
    );

    for (const currentAccount of historicalReportAfter.cashAccounts) {
      const previousAccount = historicalReportBefore.cashAccounts.find(
        (account) => account.payment_method === currentAccount.payment_method,
      );

      expect(previousAccount).toBeDefined();

      const addedIn =
        Number(currentAccount.total_in || 0) -
        Number(previousAccount?.total_in || 0);

      const addedOut =
        Number(currentAccount.total_out || 0) -
        Number(previousAccount?.total_out || 0);

      expect(addedIn).toBeGreaterThanOrEqual(0);
      expect(addedOut).toBeGreaterThanOrEqual(0);
      expect(addedIn).toBeCloseTo(addedOut, 2);
    }

    // RETURN_REPORT_PROFIT_PARITY
    const returnSaleAccounting = db
      .prepare(
        `
      SELECT
        s.grand_total AS revenue,
        COALESCE(SUM(
          COALESCE(si.cost_value, si.unit_cost * si.quantity, 0)
        ), 0) AS cost
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      WHERE s.id = ?
      GROUP BY s.id
    `,
      )
      .get(sale.saleId) as {
      revenue: number;
      cost: number;
    };

    const historicalReturnAccounting = db
      .prepare(
        `
      SELECT
        sr.refund_amount AS reversed_revenue,
        COALESCE(SUM(
          COALESCE(sri.cost_value, sri.unit_cost * sri.quantity, 0)
        ), 0) AS reversed_cost
      FROM sale_returns sr
      JOIN sale_return_items sri ON sri.return_id = sr.id
      WHERE sr.replacement_return_id = ?
      GROUP BY sr.id
    `,
      )
      .get(approved.returnId) as
      | {
          reversed_revenue: number;
          reversed_cost: number;
        }
      | undefined;

    expect(historicalReturnAccounting).toBeDefined();

    const expectedHistoricalReturnProfit =
      Number(returnSaleAccounting.revenue) -
      Number(returnSaleAccounting.cost) -
      Number(historicalReturnAccounting!.reversed_revenue) +
      Number(historicalReturnAccounting!.reversed_cost);

    // The historical report must contain the actual old operation.
    expect(historicalReportBefore.summary.sales_count).toBe(1);
    expect(historicalReportBefore.summary.gross_sales).toBeCloseTo(300, 2);
    expect(historicalReportBefore.summary.total_returns).toBeCloseTo(150, 2);
    expect(historicalReportBefore.summary.net_sales).toBeCloseTo(150, 2);

    expect(
      historicalReportBefore.summary.net_profit_after_discounts,
    ).toBeCloseTo(expectedHistoricalReturnProfit, 2);

    expect(
      historicalReportAfter.summary.net_profit_after_discounts,
    ).toBeCloseTo(expectedHistoricalReturnProfit, 2);

    // Equal-value correction: reversal + replacement = zero today.
    expect(currentDayReportBefore.summary.net_sales).toBeCloseTo(0, 2);
    expect(currentDayReportAfter.summary.net_sales).toBeCloseTo(0, 2);

    expect(
      currentDayReportBefore.summary.net_profit_after_discounts,
    ).toBeCloseTo(0, 2);

    expect(
      currentDayReportAfter.summary.net_profit_after_discounts,
    ).toBeCloseTo(0, 2);

    expect(currentDayReportAfter.summary.final_net_profit).toBeCloseTo(
      currentDayReportBefore.summary.final_net_profit,
      2,
    );

    const crossOldAfter = getCashShiftDetails(crossOriginalShift!.id);
    const crossNewAfter = getCashShiftDetails(crossNewShift.id);

    expect(crossOldAfter.sales_summary.net_sales).toBe(
      crossOldBefore.sales_summary.net_sales,
    );

    expect(crossOldAfter.operations_summary.returns_count).toBe(
      crossOldBefore.operations_summary.returns_count,
    );

    expect(crossOldAfter.operations_summary.returns_total).toBe(
      crossOldBefore.operations_summary.returns_total,
    );

    expect(Number(approved.cancellation_shift_id)).toBe(crossNewShift.id);

    const crossReplacement = db
      .prepare('SELECT shift_id FROM sale_returns WHERE id = ?')
      .get(approved.returnId) as { shift_id: number };

    expect(Number(crossReplacement.shift_id)).toBe(crossNewShift.id);

    // The correction repeats the same financial amount.
    // Reversing the old operation and creating its replacement
    // must have a net sales effect of zero in the new shift.
    expect(Number(crossNewAfter.sales_summary.net_sales)).toBeCloseTo(0, 2);

    const audit = db
      .prepare(
        "SELECT * FROM activity_logs WHERE action = 'sale_return_updated' ORDER BY id DESC LIMIT 1",
      )
      .get() as Record<string, any> | undefined;

    expect(audit).toBeTruthy();

    const details = JSON.parse(String(audit!.details));

    expect(Number(details.previous_id)).toBe(Number(original.returnId));

    expect(Number(details.replacement_id)).toBe(Number(approved.returnId));

    expect(Number(audit!.approved_by ?? details.approved_by)).toBe(approver.id);
  });

  it('reconciles customer debt when correcting a credit sale exchange', async () => {
    const db = getDb();
    const admin = findUserByUsername('admin')!;

    const client = makeClient();
    startAuthSession(client.event, admin.id);

    const customer = await invoke(client.event, 'customers:create', {
      name: 'Credit Exchange Correction Customer',
      phone: '01088997766',
      credit_limit: 5000,
      credit_days: 30,
    });

    expect(Number(customer.id)).toBeGreaterThan(0);

    const balance = () => {
      const row = db
        .prepare('SELECT balance FROM customers WHERE id = ?')
        .get(customer.id) as { balance: number };

      return Number(row.balance);
    };

    const variants = [
      { barcode: 'CREDIT-EXC-150', price: 150 },
      { barcode: 'CREDIT-EXC-100', price: 100 },
      { barcode: 'CREDIT-EXC-050', price: 50 },
    ];

    for (const [index, variant] of variants.entries()) {
      createProduct({
        name: `Credit Exchange Product ${index + 1}`,
        category_id: null,
        variants: [
          {
            barcode: variant.barcode,
            size: 'M',
            color: 'Black',
            buy_price: 25,
            sell_price: variant.price,
            min_stock: 0,
            opening_qty: 10,
          },
        ],
      });
    }

    const oldVariant = getVariantByBarcode('CREDIT-EXC-150') as any;
    const middleVariant = getVariantByBarcode('CREDIT-EXC-100') as any;
    const finalVariant = getVariantByBarcode('CREDIT-EXC-050') as any;

    expect(oldVariant).toBeTruthy();
    expect(middleVariant).toBeTruthy();
    expect(finalVariant).toBeTruthy();

    const shift = openCashShift({
      opened_by: admin.id,
      opening_counted_amount: 0,
    });

    expect(shift.id).toBeGreaterThan(0);

    // Credit sale: customer owes 150.
    const sale = await invoke(client.event, 'sales:create', {
      customer_id: customer.id,
      promotion_ids: [],
      sub_total: 150,
      discount_value: 0,
      grand_total: 150,
      paid: 0,
      remaining_amount: 150,
      payment_status: 'unpaid',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: oldVariant.variant_id,
          product_name: oldVariant.product_name,
          barcode: oldVariant.barcode,
          size: oldVariant.size,
          color: oldVariant.color,
          quantity: 1,
          unit_price: 150,
        },
      ],
    });

    expect(sale.success, sale.message).toBe(true);
    expect(balance()).toBe(150);

    const state = await invoke(
      client.event,
      'sales:exchange-state',
      sale.saleId,
    );

    const group = state.groups.find(
      (entry: any) => entry.group_kind === 'regular',
    );

    expect(group).toBeTruthy();
    expect(group.units.length).toBeGreaterThan(0);

    const unitId = Number(group.units[0].id);

    // First exchange: 150 -> 100.
    const original = await invoke(client.event, 'sales:exchange', {
      original_sale_id: sale.saleId,
      payment_method: 'store_cash',
      discount_type: 'amount',
      discount_input: 0,
      items: [
        {
          promotion_unit_id: unitId,
          new_variant_id: middleVariant.variant_id,
        },
      ],
    });

    expect(Number(original.exchangeId)).toBeGreaterThan(0);
    expect(Number(original.difference_amount)).toBe(-50);
    expect(balance()).toBe(100);

    const previous = db
      .prepare('SELECT * FROM sale_exchanges WHERE id = ?')
      .get(original.exchangeId) as any;

    expect(Number(previous.debt_reduction_amount)).toBe(50);
    expect(Number(previous.cash_refund_amount)).toBe(0);

    // Correct the exchange from 100 to 50.
    const payload = {
      exchange_id: original.exchangeId,
      edit_reason: 'Correct replacement product on credit sale',
      reason: 'Correct product price',
      payment_method: 'store_cash',
      discount_type: 'amount',
      discount_input: 0,
      items: [
        {
          promotion_unit_id: unitId,
          new_variant_id: finalVariant.variant_id,
        },
      ],
    };

    const financialSnapshot = () => ({
      customer: db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(customer.id),
      sale: db.prepare('SELECT * FROM sales WHERE id = ?').get(sale.saleId),
      exchanges: db.prepare('SELECT * FROM sale_exchanges ORDER BY id').all(),
      movements: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    });

    const beforePreview = financialSnapshot();

    const preview = await invoke(
      client.event,
      'sales:preview-exchange-update',
      payload,
    );

    expect(preview.previous.value).toBe(-50);
    expect(preview.proposed.value).toBe(-100);
    expect(preview.proposed.debt_reduction).toBe(100);
    expect(preview.proposed.cash_refund).toBe(0);
    expect(preview.proposed.cash_collection).toBe(0);

    // ERP_CORRECTION_HARDENING_V15: admin balance visibility.
    for (const account of preview.cash_accounts) {
      expect(typeof account.before).toBe('number');
      expect(typeof account.after).toBe('number');
    }

    expect(preview.customer).toBeTruthy();
    expect(preview.customer.balance_before).toBe(100);
    expect(preview.customer.balance_after).toBe(50);
    expect(preview.customer.balance_delta).toBe(-50);

    expect(financialSnapshot()).toEqual(beforePreview);

    const updated = await invoke(
      client.event,
      'sales:update-exchange',
      payload,
    );

    expect(updated.success, updated.message).toBe(true);
    expect(Number(updated.exchangeId)).toBeGreaterThan(0);
    expect(updated.exchangeId).not.toBe(original.exchangeId);

    // Actual customer debt must match the preview.
    expect(balance()).toBe(50);
    expect(balance()).toBe(preview.customer.balance_after);

    const replacement = db
      .prepare('SELECT * FROM sale_exchanges WHERE id = ?')
      .get(updated.exchangeId) as any;

    expect(Number(replacement.difference_amount)).toBe(-100);
    expect(Number(replacement.debt_reduction_amount)).toBe(100);
    expect(Number(replacement.cash_refund_amount)).toBe(0);
    expect(Number(replacement.cash_collection_amount)).toBe(0);

    expect(Number(replacement.difference_amount)).toBe(preview.proposed.value);

    expect(Number(replacement.debt_reduction_amount)).toBe(
      preview.proposed.debt_reduction,
    );

    const cancelled = db
      .prepare(
        'SELECT cancelled_at, replacement_exchange_id FROM sale_exchanges WHERE id = ?',
      )
      .get(original.exchangeId) as any;

    expect(cancelled.cancelled_at).toBeTruthy();
    expect(Number(cancelled.replacement_exchange_id)).toBe(
      Number(updated.exchangeId),
    );

    const active = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sale_exchanges
         WHERE original_sale_id = ?
           AND cancelled_at IS NULL`,
      )
      .get(sale.saleId) as { count: number };

    expect(Number(active.count)).toBe(1);

    // A debt-only correction must not change cash account balances.
    expect(
      preview.cash_accounts.every(
        (account: any) => Math.abs(Number(account.delta)) < 0.001,
      ),
    ).toBe(true);
    // EXCHANGE_COST_PROFIT_REGRESSION
    const originalCost = db
      .prepare(
        `
      SELECT COALESCE(SUM(
        COALESCE(cost_value, unit_cost * quantity, 0)
      ), 0) AS cost
      FROM sale_items WHERE sale_id = ?
    `,
      )
      .get(sale.saleId) as { cost: number };

    const replacementCosts = db
      .prepare(
        `
      SELECT
        COALESCE(SUM(
          COALESCE(old_cost_value, old_unit_cost * quantity, 0)
        ), 0) AS old_cost,
        COALESCE(SUM(
          COALESCE(new_cost_value, new_unit_cost * quantity, 0)
        ), 0) AS new_cost
      FROM sale_exchange_items
      WHERE exchange_id = ?
    `,
      )
      .get(updated.exchangeId) as {
      old_cost: number;
      new_cost: number;
    };

    const originalCostValue = Number(originalCost.cost);
    const oldCostValue = Number(replacementCosts.old_cost);
    const newCostValue = Number(replacementCosts.new_cost);

    expect(originalCostValue).toBeCloseTo(25, 2);
    expect(oldCostValue).toBeCloseTo(25, 2);
    expect(newCostValue).toBeCloseTo(25, 2);

    const currentCost = originalCostValue - oldCostValue + newCostValue;

    const saleTotal = db
      .prepare('SELECT grand_total FROM sales WHERE id = ?')
      .get(sale.saleId) as { grand_total: number };

    const finalRevenue =
      Number(saleTotal.grand_total) + Number(replacement.difference_amount);

    expect(finalRevenue).toBeCloseTo(50, 2);
    expect(currentCost).toBeCloseTo(25, 2);
    expect(finalRevenue - currentCost).toBeCloseTo(25, 2);

    const availableStock = (variantId: number) => {
      const result = db
        .prepare(
          `
        SELECT COALESCE(SUM(
          CASE
            WHEN type = 'in' THEN quantity
            WHEN type = 'out' THEN -quantity
            ELSE 0
          END
        ), 0) AS quantity
        FROM stock_movements WHERE variant_id = ?
      `,
        )
        .get(variantId) as { quantity: number };

      return Number(result.quantity);
    };

    expect(availableStock(Number(oldVariant.variant_id))).toBe(10);
    expect(availableStock(Number(middleVariant.variant_id))).toBe(10);
    expect(availableStock(Number(finalVariant.variant_id))).toBe(9);
  });
  it('enforces real admin approval for an aged sale exchange update', async () => {
    const db = getDb();

    const cashier = createUser(
      'Exchange Correction Cashier',
      'exchange_correction_cashier',
      'Cashier5678',
      'cashier',
    );

    const approver = createUser(
      'Exchange Correction Approver',
      'exchange_correction_admin',
      'Admin1234',
      'admin',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),
      'sales.exchanges',
    ]);

    openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    createProduct({
      name: 'Exchange Original Product',
      category_id: null,
      variants: [
        {
          barcode: 'EXC-APPROVAL-OLD',
          size: 'M',
          color: 'Black',
          buy_price: 50,
          sell_price: 100,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    createProduct({
      name: 'Exchange Replacement Product',
      category_id: null,
      variants: [
        {
          barcode: 'EXC-APPROVAL-NEW',
          size: 'L',
          color: 'Blue',
          buy_price: 75,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    const oldVariant = getVariantByBarcode('EXC-APPROVAL-OLD') as any;

    const newVariant = getVariantByBarcode('EXC-APPROVAL-NEW') as any;

    const client = makeClient();
    startAuthSession(client.event, cashier.id);

    const sale = await invoke(client.event, 'sales:create', {
      customer_id: null,
      promotion_ids: [],
      sub_total: 100,
      discount_value: 0,
      grand_total: 100,
      paid: 100,
      remaining_amount: 0,
      payment_status: 'paid',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: oldVariant.variant_id,
          product_name: oldVariant.product_name,
          barcode: oldVariant.barcode,
          size: oldVariant.size,
          color: oldVariant.color,
          quantity: 1,
          unit_price: 100,
        },
      ],
    });

    expect(sale.success).toBe(true);

    const state = await invoke(
      client.event,
      'sales:exchange-state',
      sale.saleId,
    );

    const group = state.groups.find((row: any) => row.group_kind === 'regular');

    expect(group).toBeTruthy();
    expect(group.units.length).toBeGreaterThan(0);

    const item = {
      promotion_unit_id: Number(group.units[0].id),
      new_variant_id: Number(newVariant.variant_id),
    };

    const original = await invoke(client.event, 'sales:exchange', {
      original_sale_id: sale.saleId,
      payment_method: 'store_cash',
      items: [item],
    });

    expect(Number(original.exchangeId)).toBeGreaterThan(0);

    expect(Number(original.amount_to_collect)).toBe(50);

    // ERP_CORRECTION_HARDENING_V15: cashier account privacy - exchanges.
    const cashierExchangeBefore = {
      exchanges: db.prepare('SELECT * FROM sale_exchanges ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    };

    const cashierExchangePreview = await invoke(
      client.event,
      'sales:preview-exchange-update',
      {
        exchange_id: original.exchangeId,
        edit_reason: 'Check cashier exchange privacy',
        payment_method: 'store_cash',
        items: [item],
      },
    );

    expect(cashierExchangePreview.cash_accounts.length).toBeGreaterThan(0);

    for (const account of cashierExchangePreview.cash_accounts) {
      expect(Object.keys(account).sort()).toEqual(['account', 'delta']);
    }

    expect(cashierExchangePreview.exchange_item_prices).toHaveLength(1);

    expect({
      exchanges: db.prepare('SELECT * FROM sale_exchanges ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
    }).toEqual(cashierExchangeBefore);

    // تغيير تاريخ العملية في قاعدة الاختبارات فقط.
    db.prepare(
      "UPDATE sale_exchanges SET created_at = datetime('now', '-25 hours') WHERE id = ?",
    ).run(original.exchangeId);

    const snapshot = () => ({
      exchanges: db.prepare('SELECT * FROM sale_exchanges ORDER BY id').all(),
      items: db.prepare('SELECT * FROM sale_exchange_items ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
      audit: db
        .prepare(
          "SELECT * FROM activity_logs WHERE action = 'sale_exchange_updated' ORDER BY id",
        )
        .all(),
    });

    const before = snapshot();

    const payload = {
      exchange_id: original.exchangeId,
      edit_reason: 'Approved exchange correction test',
      reason: 'Corrected exchange details',
      payment_method: 'store_cash',
      items: [item],
    };

    // 1. رفض التعديل بدون اعتماد.
    const missing = await invoke(
      client.event,
      'sales:update-exchange',
      payload,
    );

    expect(missing.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // 2. رفض كلمة مرور المدير الخاطئة.
    const wrong = await invoke(client.event, 'sales:update-exchange', {
      ...payload,
      admin_username: 'exchange_correction_admin',
      admin_password: 'wrong-password',
    });

    expect(wrong.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // 3. قبول الاعتماد الصحيح.
    const approved = await invoke(client.event, 'sales:update-exchange', {
      ...payload,
      admin_username: 'exchange_correction_admin',
      admin_password: 'Admin1234',
    });

    expect(approved.success, approved.message).toBe(true);

    expect(Number(approved.exchangeId)).not.toBe(Number(original.exchangeId));

    const previous = db
      .prepare(
        'SELECT cancelled_at, replacement_exchange_id FROM sale_exchanges WHERE id = ?',
      )
      .get(original.exchangeId) as any;

    expect(previous.cancelled_at).toBeTruthy();

    expect(Number(previous.replacement_exchange_id)).toBe(
      Number(approved.exchangeId),
    );

    // 4. التحقق من سجل التعديل وهوية المدير.
    // SHIFT_EXCHANGE_CORRECTION_REGRESSION
    const exchangeShift = db
      .prepare('SELECT shift_id FROM sales WHERE id = ?')
      .get(sale.saleId) as { shift_id: number };

    const exchangeReviewer = makeClient();
    startAuthSession(exchangeReviewer.event, approver.id);

    const exchangeShiftDetails = await invoke(
      exchangeReviewer.event,
      'cash-shifts:details',
      exchangeShift.shift_id,
    );

    expect(
      Number(exchangeShiftDetails.operations_summary.exchanges_count),
    ).toBe(1);
    expect(
      Number(exchangeShiftDetails.operations_summary.exchange_cash_collection),
    ).toBe(50);
    expect(
      Number(exchangeShiftDetails.operations_summary.exchange_difference),
    ).toBe(50);
    expect(Number(exchangeShiftDetails.sales_summary.net_sales)).toBe(150);

    const exchangeCorrectionEvent = exchangeShiftDetails.timeline.find(
      (entry: any) =>
        entry.action === 'sale_exchange_updated' &&
        Number(entry.entity_id) === Number(approved.exchangeId),
    );

    expect(exchangeCorrectionEvent).toBeTruthy();
    expect(exchangeCorrectionEvent.approved_by_name).toBe(approver.name);

    const audit = db
      .prepare(
        "SELECT * FROM activity_logs WHERE action = 'sale_exchange_updated' ORDER BY id DESC LIMIT 1",
      )
      .get() as Record<string, any> | undefined;

    expect(audit).toBeTruthy();

    const details = JSON.parse(String(audit!.details));

    expect(Number(details.previous_id)).toBe(Number(original.exchangeId));

    expect(Number(details.replacement_id)).toBe(Number(approved.exchangeId));

    expect(Number(audit!.approved_by ?? details.approved_by)).toBe(approver.id);

    // 5. منع تعديل النسخة القديمة مرة ثانية.
    const repeated = await invoke(client.event, 'sales:update-exchange', {
      ...payload,
      admin_username: 'exchange_correction_admin',
      admin_password: 'Admin1234',
    });

    expect(repeated.success).toBe(false);
  });
  it('preserves two shifts when correcting an aged sale exchange', async () => {
    const db = getDb();

    const cashier = createUser(
      'Exchange Correction Cashier',
      'exchange_correction_cashier',
      'Cashier5678',
      'cashier',
    );

    const approver = createUser(
      'Exchange Correction Approver',
      'exchange_correction_admin',
      'Admin1234',
      'admin',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),
      'sales.exchanges',
    ]);

    openCashShift({
      opened_by: cashier.id,
      opening_counted_amount: 0,
    });

    createProduct({
      name: 'Exchange Original Product',
      category_id: null,
      variants: [
        {
          barcode: 'EXC-APPROVAL-OLD',
          size: 'M',
          color: 'Black',
          buy_price: 50,
          sell_price: 100,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    createProduct({
      name: 'Exchange Replacement Product',
      category_id: null,
      variants: [
        {
          barcode: 'EXC-APPROVAL-NEW',
          size: 'L',
          color: 'Blue',
          buy_price: 75,
          sell_price: 150,
          min_stock: 0,
          opening_qty: 10,
        },
      ],
    });

    const oldVariant = getVariantByBarcode('EXC-APPROVAL-OLD') as any;

    const newVariant = getVariantByBarcode('EXC-APPROVAL-NEW') as any;

    const client = makeClient();
    startAuthSession(client.event, cashier.id);

    const sale = await invoke(client.event, 'sales:create', {
      customer_id: null,
      promotion_ids: [],
      sub_total: 100,
      discount_value: 0,
      grand_total: 100,
      paid: 100,
      remaining_amount: 0,
      payment_status: 'paid',
      change_amount: 0,
      payment_method: 'cash',
      items: [
        {
          variant_id: oldVariant.variant_id,
          product_name: oldVariant.product_name,
          barcode: oldVariant.barcode,
          size: oldVariant.size,
          color: oldVariant.color,
          quantity: 1,
          unit_price: 100,
        },
      ],
    });

    expect(sale.success).toBe(true);

    const state = await invoke(
      client.event,
      'sales:exchange-state',
      sale.saleId,
    );

    const group = state.groups.find((row: any) => row.group_kind === 'regular');

    expect(group).toBeTruthy();
    expect(group.units.length).toBeGreaterThan(0);

    const item = {
      promotion_unit_id: Number(group.units[0].id),
      new_variant_id: Number(newVariant.variant_id),
    };

    const original = await invoke(client.event, 'sales:exchange', {
      original_sale_id: sale.saleId,
      payment_method: 'store_cash',
      items: [item],
    });

    expect(Number(original.exchangeId)).toBeGreaterThan(0);

    expect(Number(original.amount_to_collect)).toBe(50);

    // تغيير تاريخ العملية في قاعدة الاختبارات فقط.
    db.prepare(
      "UPDATE sale_exchanges SET created_at = datetime('now', '-25 hours') WHERE id = ?",
    ).run(original.exchangeId);

    const snapshot = () => ({
      exchanges: db.prepare('SELECT * FROM sale_exchanges ORDER BY id').all(),
      items: db.prepare('SELECT * FROM sale_exchange_items ORDER BY id').all(),
      cash: db.prepare('SELECT * FROM cash_movements ORDER BY id').all(),
      stock: db.prepare('SELECT * FROM stock_movements ORDER BY id').all(),
      audit: db
        .prepare(
          "SELECT * FROM activity_logs WHERE action = 'sale_exchange_updated' ORDER BY id",
        )
        .all(),
    });

    // CROSS_SHIFT_CORRECTION_SETUP
    const crossOriginalShift = getOpenCashShift();

    expect(crossOriginalShift).toBeTruthy();

    const crossOldBefore = getCashShiftDetails(crossOriginalShift!.id);

    const crossClosingAmount = Number(
      getCashShiftExpectedBalance(crossOriginalShift!.id)
        .expected_closing_amount,
    );

    expect(crossClosingAmount).toBeGreaterThanOrEqual(0);

    closeCashShift({
      shift_id: crossOriginalShift!.id,
      closing_counted_amount: crossClosingAmount,
      left_for_next_shift: crossClosingAmount,
      closed_by: cashier.id,
    });

    const crossNewShift = openCashShift({
      opening_counted_amount: crossClosingAmount,
      opened_by: approver.id,
    });

    expect(crossNewShift.id).not.toBe(crossOriginalShift!.id);

    // CROSS_DATE_REPORT_REGRESSION
    // Simulate an original shift belonging to the previous business day.
    const currentReportDay = (
      db
        .prepare('SELECT business_date AS day FROM cash_shifts WHERE id = ?')
        .get(crossNewShift.id) as { day: string }
    ).day;

    const previousReportDay = (
      db.prepare("SELECT date(?, '-1 day') AS day").get(currentReportDay) as {
        day: string;
      }
    ).day;

    expect(previousReportDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    db.prepare('UPDATE cash_shifts SET business_date = ? WHERE id = ?').run(
      previousReportDay,
      crossOriginalShift!.id,
    );

    const historicalReportBefore = getReportsSummary({
      date_from: previousReportDay,
      date_to: previousReportDay,
    });

    const currentDayReportBefore = getReportsSummary({
      date_from: currentReportDay,
      date_to: currentReportDay,
    });
    const crossManagerClient = makeClient();
    startAuthSession(crossManagerClient.event, approver.id);

    const before = snapshot();

    const payload = {
      exchange_id: original.exchangeId,
      edit_reason: 'Approved exchange correction test',
      reason: 'Corrected exchange details',
      payment_method: 'store_cash',
      items: [item],
    };

    // 1. رفض التعديل بدون اعتماد.
    const missing = await invoke(
      crossManagerClient.event,
      'sales:update-exchange',
      payload,
    );

    expect(missing.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // 2. رفض كلمة مرور المدير الخاطئة.
    const wrong = await invoke(
      crossManagerClient.event,
      'sales:update-exchange',
      {
        ...payload,
        admin_username: 'exchange_correction_admin',
        admin_password: 'wrong-password',
      },
    );

    expect(wrong.success).toBe(false);
    expect(snapshot()).toEqual(before);

    // 3. قبول الاعتماد الصحيح.
    const approved = await invoke(
      crossManagerClient.event,
      'sales:update-exchange',
      {
        ...payload,
        admin_username: 'exchange_correction_admin',
        admin_password: 'Admin1234',
      },
    );

    expect(approved.success, approved.message).toBe(true);

    expect(Number(approved.exchangeId)).not.toBe(Number(original.exchangeId));

    const previous = db
      .prepare(
        'SELECT cancelled_at, replacement_exchange_id FROM sale_exchanges WHERE id = ?',
      )
      .get(original.exchangeId) as any;

    expect(previous.cancelled_at).toBeTruthy();

    expect(Number(previous.replacement_exchange_id)).toBe(
      Number(approved.exchangeId),
    );

    // 4. التحقق من سجل التعديل وهوية المدير.
    // CROSS_SHIFT_CORRECTION_ASSERTIONS
    // CROSS_DATE_REPORT_ASSERTIONS
    // CURRENT_DAY_EXCHANGE_REPORT_REGRESSION
    const currentDayReportAfter = getReportsSummary({
      date_from: currentReportDay,
      date_to: currentReportDay,
    });

    const getCurrentDayCashierNetSales = (
      report: ReturnType<typeof getReportsSummary>,
    ) => {
      expect(Array.isArray(report.cashierSales)).toBe(true);

      return report.cashierSales.reduce(
        (sum, row) => sum + Number(row.net_sales || 0),
        0,
      );
    };

    const currentDayNetBefore = getCurrentDayCashierNetSales(
      currentDayReportBefore,
    );

    const currentDayNetAfter = getCurrentDayCashierNetSales(
      currentDayReportAfter,
    );

    // Cancelling and recreating the same-value operation
    // must not generate new net sales in the correction day.
    expect(currentDayNetAfter).toBeCloseTo(currentDayNetBefore, 2);

    const historicalReportAfter = getReportsSummary({
      date_from: previousReportDay,
      date_to: previousReportDay,
    });

    // A correction in the new shift must not rewrite
    // the previous business day's financial report.
    // Compare all historical report fields, excluding only
    // cumulative gross cash movement turnover.
    const stableHistoricalReport = (report: typeof historicalReportBefore) => ({
      ...report,
      cashAccounts: report.cashAccounts.map((account) => {
        const stable: Record<string, unknown> = { ...account };
        delete stable.total_in;
        delete stable.total_out;
        return stable;
      }),
    });

    expect(stableHistoricalReport(historicalReportAfter)).toEqual(
      stableHistoricalReport(historicalReportBefore),
    );

    // Reversal and replacement can increase gross movements,
    // but their net cash effect must remain zero.
    expect(historicalReportAfter.cashAccounts.length).toBe(
      historicalReportBefore.cashAccounts.length,
    );

    for (const currentAccount of historicalReportAfter.cashAccounts) {
      const previousAccount = historicalReportBefore.cashAccounts.find(
        (account) => account.payment_method === currentAccount.payment_method,
      );

      expect(previousAccount).toBeDefined();

      const addedIn =
        Number(currentAccount.total_in || 0) -
        Number(previousAccount?.total_in || 0);

      const addedOut =
        Number(currentAccount.total_out || 0) -
        Number(previousAccount?.total_out || 0);

      expect(addedIn).toBeGreaterThanOrEqual(0);
      expect(addedOut).toBeGreaterThanOrEqual(0);
      expect(addedIn).toBeCloseTo(addedOut, 2);
    }

    // EXCHANGE_REPORT_PROFIT_PARITY
    const exchangeSaleAccounting = db
      .prepare(
        `
      SELECT
        s.grand_total AS revenue,
        COALESCE(SUM(
          COALESCE(si.cost_value, si.unit_cost * si.quantity, 0)
        ), 0) AS cost
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      WHERE s.id = ?
      GROUP BY s.id
    `,
      )
      .get(sale.saleId) as {
      revenue: number;
      cost: number;
    };

    const historicalExchangeAccounting = db
      .prepare(
        `
      SELECT
        se.difference_amount AS revenue_delta,
        COALESCE(SUM(
          COALESCE(
            sei.new_cost_value,
            COALESCE(sei.new_unit_cost, 0) * sei.quantity
          ) -
          COALESCE(
            sei.old_cost_value,
            COALESCE(sei.old_unit_cost, 0) * sei.quantity
          )
        ), 0) AS cost_delta
      FROM sale_exchanges se
      JOIN sale_exchange_items sei ON sei.exchange_id = se.id
      WHERE se.replacement_exchange_id = ?
      GROUP BY se.id
    `,
      )
      .get(approved.exchangeId) as
      | {
          revenue_delta: number;
          cost_delta: number;
        }
      | undefined;

    expect(historicalExchangeAccounting).toBeDefined();

    const expectedHistoricalExchangeProfit =
      Number(exchangeSaleAccounting.revenue) -
      Number(exchangeSaleAccounting.cost) +
      Number(historicalExchangeAccounting!.revenue_delta) -
      Number(historicalExchangeAccounting!.cost_delta);

    // The historical report must contain the original exchange.
    expect(historicalReportBefore.summary.sales_count).toBe(1);
    expect(historicalReportBefore.summary.exchange_adjustment).toBeCloseTo(
      50,
      2,
    );

    expect(historicalReportBefore.summary.net_sales).toBeCloseTo(150, 2);

    expect(
      historicalReportBefore.summary.net_profit_after_discounts,
    ).toBeCloseTo(expectedHistoricalExchangeProfit, 2);

    expect(
      historicalReportAfter.summary.net_profit_after_discounts,
    ).toBeCloseTo(expectedHistoricalExchangeProfit, 2);

    // Equal-value correction: no new net revenue or profit.
    expect(currentDayReportBefore.summary.net_sales).toBeCloseTo(0, 2);
    expect(currentDayReportAfter.summary.net_sales).toBeCloseTo(0, 2);

    expect(
      currentDayReportBefore.summary.net_profit_after_discounts,
    ).toBeCloseTo(0, 2);

    expect(
      currentDayReportAfter.summary.net_profit_after_discounts,
    ).toBeCloseTo(0, 2);

    expect(currentDayReportAfter.summary.final_net_profit).toBeCloseTo(
      currentDayReportBefore.summary.final_net_profit,
      2,
    );

    const crossOldAfter = getCashShiftDetails(crossOriginalShift!.id);
    const crossNewAfter = getCashShiftDetails(crossNewShift.id);

    expect(crossOldAfter.sales_summary.net_sales).toBe(
      crossOldBefore.sales_summary.net_sales,
    );

    expect(crossOldAfter.operations_summary.exchanges_count).toBe(
      crossOldBefore.operations_summary.exchanges_count,
    );

    expect(crossOldAfter.operations_summary.exchange_difference).toBe(
      crossOldBefore.operations_summary.exchange_difference,
    );

    expect(Number(approved.cancellation_shift_id)).toBe(crossNewShift.id);

    const crossReplacement = db
      .prepare('SELECT shift_id FROM sale_exchanges WHERE id = ?')
      .get(approved.exchangeId) as { shift_id: number };

    expect(Number(crossReplacement.shift_id)).toBe(crossNewShift.id);

    // The correction repeats the same financial amount.
    // Reversing the old operation and creating its replacement
    // must have a net sales effect of zero in the new shift.
    expect(Number(crossNewAfter.sales_summary.net_sales)).toBeCloseTo(0, 2);

    const audit = db
      .prepare(
        "SELECT * FROM activity_logs WHERE action = 'sale_exchange_updated' ORDER BY id DESC LIMIT 1",
      )
      .get() as Record<string, any> | undefined;

    expect(audit).toBeTruthy();

    const details = JSON.parse(String(audit!.details));

    expect(Number(details.previous_id)).toBe(Number(original.exchangeId));

    expect(Number(details.replacement_id)).toBe(Number(approved.exchangeId));

    expect(Number(audit!.approved_by ?? details.approved_by)).toBe(approver.id);

    // 5. منع تعديل النسخة القديمة مرة ثانية.
    const repeated = await invoke(
      crossManagerClient.event,
      'sales:update-exchange',
      {
        ...payload,
        admin_username: 'exchange_correction_admin',
        admin_password: 'Admin1234',
      },
    );

    expect(repeated.success).toBe(false);
  });

  it('rejects malformed return and exchange payloads before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    /*
     * Number(true) = 1
     * فلا نقبل Boolean كرقم فاتورة.
     */
    await expect(
      invoke(event, 'sales:return', {
        original_sale_id: true,

        refund_payment_method: 'cash',

        items: [
          {
            sale_item_id: 1,

            variant_id: 1,

            quantity: 1,
          },
        ],
      }),
    ).rejects.toThrow('رقم الفاتورة الأصلية غير صحيح');

    /*
     * طريقة رد مجهولة لا تتحول
     * بصمت إلى store_cash.
     */
    await expect(
      invoke(event, 'sales:return', {
        original_sale_id: 1,

        refund_payment_method: 'fake_refund_account',

        items: [
          {
            sale_item_id: 1,

            variant_id: 1,

            quantity: 1,
          },
        ],
      }),
    ).rejects.toThrow('طريقة رد قيمة المرتجع غير صحيح');

    /*
     * Number(true) = 1
     * كذلك في وحدات الاستبدال.
     */
    await expect(
      invoke(event, 'sales:exchange', {
        original_sale_id: 1,

        payment_method: 'cash',

        items: [
          {
            promotion_unit_id: true,

            new_variant_id: 1,
          },
        ],
      }),
    ).rejects.toThrow('رقم قطعة الاستبدال غير صحيح');

    await expect(
      invoke(event, 'sales:exchange', {
        original_sale_id: 1,

        payment_method: 'fake_exchange_account',

        items: [
          {
            promotion_unit_id: 1,

            new_variant_id: 1,
          },
        ],
      }),
    ).rejects.toThrow('طريقة دفع فرق الاستبدال غير صحيح');
  });

  it('rejects malformed customer and liability payloads before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(invoke(event, 'customers:get-by-id', true)).rejects.toThrow(
      'رقم العميل غير صحيح',
    );

    await expect(
      invoke(event, 'customers:create', {
        name: true,
      }),
    ).rejects.toThrow('اسم العميل');

    await expect(
      invoke(event, 'customers:record-payment', {
        customer_id: 1,
        amount: true,
        payment_method: 'cash',
      }),
    ).rejects.toThrow('مبلغ دفعة العميل غير صحيح');

    await expect(
      invoke(event, 'customers:adjust-points', {
        customer_id: 1,
        points: 1.5,
      }),
    ).rejects.toThrow('عدد النقاط غير صحيح');

    await expect(
      invoke(event, 'liabilities:create', {
        party_name: 'Test Party',

        title: 'Test Liability',

        total_amount: true,
      }),
    ).resolves.toMatchObject({
      success: false,
    });

    await expect(invoke(event, 'liabilities:statement', true)).rejects.toThrow(
      'رقم الالتزام غير صحيح',
    );
  });

  it('rejects malformed purchase order and product payloads before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'purchases:create', {
        supplier_id: true,

        payment_method: 'cash',

        items: [
          {
            variant_id: 1,

            quantity: 1,

            unit_cost: 10,
          },
        ],
      }),
    ).rejects.toThrow('رقم المورد غير صحيح');

    await expect(
      invoke(event, 'purchases:create', {
        supplier_id: 1,

        payment_method: 'fake_account',

        items: [
          {
            variant_id: 1,

            quantity: 1,

            unit_cost: 10,
          },
        ],
      }),
    ).rejects.toThrow('طريقة دفع فاتورة الشراء غير صحيح');

    await expect(
      invoke(event, 'purchases:orders:create', {
        supplier_id: 1,

        items: [
          {
            variant_id: 1,

            quantity: true,

            unit_cost: 10,
          },
        ],
      }),
    ).rejects.toThrow('كمية أمر الشراء غير صحيح');

    const badProduct = await invoke(event, 'products:create', {
      name: 'Invalid Product',

      category_id: null,

      variants: [
        {
          barcode: 'INVALID-RUNTIME',

          size: 'M',

          color: 'Black',

          buy_price: true,

          sell_price: 20,

          min_stock: 0,

          opening_qty: 0,
        },
      ],
    });

    expect(badProduct).toMatchObject({
      success: false,
    });

    const badToggle = await invoke(event, 'products:toggle-active', true, 1);

    expect(badToggle).toMatchObject({
      success: false,
    });

    await expect(
      invoke(event, 'products:get-categories', {
        includeInactive: 'yes',
      }),
    ).rejects.toThrow('إظهار التصنيفات المعطلة غير صحيحة');

    await expect(
      invoke(event, 'products:list', {
        categoryId: true,
      }),
    ).rejects.toThrow('رقم التصنيف غير صحيح');

    await expect(
      invoke(event, 'products:list-page', {
        offset: true,
      }),
    ).rejects.toThrow('بداية النتائج غير صحيح');

    await expect(
      invoke(event, 'purchases:orders:list', {
        status: 'fake-status',
      }),
    ).rejects.toThrow('حالة أمر الشراء غير صحيح');
  });

  it('rejects malformed expense supplier promotion and loyalty payloads before coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'expenses:create', {
        title: 'Invalid Expense',

        amount: true,

        payment_method: 'cash',
      }),
    ).rejects.toThrow('قيمة المصروف غير صحيح');

    await expect(
      invoke(event, 'suppliers:create', {
        name: 'Invalid Supplier',

        credit_days: true,
      }),
    ).rejects.toThrow('مدة ائتمان المورد غير صحيح');

    await expect(invoke(event, 'suppliers:get-by-id', true)).rejects.toThrow(
      'رقم المورد غير صحيح',
    );

    const badPromotion = await invoke(event, 'promotions:create', {
      name: 'Invalid Promotion',

      type: 'fixed_invoice',

      value: true,

      scope_type: 'all',
    });

    expect(badPromotion).toMatchObject({
      success: false,

      message: 'قيمة العرض غير صحيح',
    });

    const badToggle = await invoke(event, 'promotions:toggle', {
      id: true,

      is_active: 1,
    });

    expect(badToggle).toMatchObject({
      success: false,

      message: 'رقم العرض غير صحيح',
    });

    await expect(
      invoke(event, 'settings:save-loyalty', {
        loyalty_enabled: true,

        loyalty_earn_amount: 100,

        loyalty_earn_points: 1,

        loyalty_point_value: true,

        loyalty_min_redeem_points: 1,
      }),
    ).rejects.toThrow('قيمة النقطة غير صحيح');

    const loyalty = await invoke(event, 'settings:save-loyalty', {
      loyalty_enabled: true,

      loyalty_earn_amount: 100.5,

      loyalty_earn_points: 5,

      loyalty_point_value: 2.5,

      loyalty_min_redeem_points: 10,
    });

    expect(loyalty).toMatchObject({
      loyalty_enabled: true,

      loyalty_earn_amount: 101,

      loyalty_earn_points: 5,

      loyalty_point_value: 3,

      loyalty_min_redeem_points: 10,
    });
  });

  it('rejects malformed inventory adjustment payloads before repository coercion', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'inventory:adjust-stock', {
        variant_id: true,
        target_stock: 10,
      }),
    ).rejects.toThrow('رقم الصنف غير صحيح');

    await expect(
      invoke(event, 'inventory:adjust-stock', {
        variant_id: 1,
        target_stock: true,
      }),
    ).rejects.toThrow('المخزون الجديد غير صحيح');
  });

  it('rejects malformed read filters instead of coercing renderer values', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'customers:list-page', {
        debtors_only: 'yes',
      }),
    ).rejects.toThrow('عرض العملاء المدينين فقط غير صحيحة');

    await expect(invoke(event, 'cash-shifts:details', true)).rejects.toThrow(
      'رقم الشفت غير صحيح',
    );

    await expect(
      invoke(event, 'sales:list', {
        payment_filter: 'fake-status',
      }),
    ).rejects.toThrow('حالة دفع فاتورة البيع غير صحيح');

    await expect(
      invoke(event, 'reports:summary', {
        user_id: true,
      }),
    ).rejects.toThrow('رقم المستخدم غير صحيح');

    await expect(
      invoke(event, 'activity:list', {
        offset: true,
      }),
    ).rejects.toThrow('بداية النتائج غير صحيح');

    await expect(
      invoke(event, 'inventory:list', {
        status: 'not-a-status',
      }),
    ).rejects.toThrow('حالة المخزون غير صحيح');

    await expect(
      invoke(event, 'inventory:list-page', {
        statuses: ['low', 'not-a-status'],
      }),
    ).rejects.toThrow('حالة المخزون غير صحيح');

    await expect(
      invoke(event, 'inventory:list-page', {
        limit: 0,
      }),
    ).rejects.toThrow('عدد النتائج غير صحيح');

    await expect(
      invoke(event, 'inventory:list-page', {
        offset: -1,
      }),
    ).rejects.toThrow('بداية النتائج غير صحيح');

    await expect(
      invoke(event, 'inventory:analytics', {
        categoryId: -1,
      }),
    ).rejects.toThrow('رقم التصنيف غير صحيح');

    await expect(
      invoke(event, 'inventory:movements', {
        variant_id: true,
      }),
    ).rejects.toThrow('رقم الصنف غير صحيح');
  });

  it('hides product cost from cashier sales reads but keeps it for admins', async () => {
    createProduct({
      name: 'Cost Protected Product',
      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'COST-SEC-001',

          size: 'M',
          color: 'Black',

          buy_price: 120,
          sell_price: 200,

          min_stock: 2,
          opening_qty: 5,
        },
      ],
    });

    const variant = getVariantByBarcode('COST-SEC-001') as any;

    expect(Number(variant.buy_price)).toBe(120);

    const cashier = createUser(
      'Cost Hidden Cashier',
      'cost_hidden_cashier',
      'Cashier5678',
      'cashier',
    );

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    const cashierSearch = await invoke(
      cashierClient.event,
      'sales:search-variants',
      'COST-SEC-001',
    );

    expect(Number(cashierSearch[0].buy_price)).toBe(0);

    const cashierBarcode = await invoke(
      cashierClient.event,
      'sales:get-variant-by-barcode',
      'COST-SEC-001',
    );

    expect(Number(cashierBarcode.buy_price)).toBe(0);

    /*
     * نثبت كمان إن تكلفة فاتورة محفوظة
     * لا تتسرب للكاشير.
     */
    const db = getDb();

    const saleResult = db
      .prepare(
        `
      INSERT INTO sales (
        type,
        user_id,
        sub_total,
        grand_total,
        paid,
        change_amount,
        payment_method
      )

      VALUES (
        'sale',
        ?,
        200,
        200,
        200,
        0,
        'store_cash'
      )
      `,
      )
      .run(cashier.id);

    const saleId = Number(saleResult.lastInsertRowid);

    db.prepare(
      `
    INSERT INTO sale_items (
      sale_id,
      variant_id,
      product_name,
      barcode,
      size,
      color,
      quantity,
      unit_cost,
      unit_price,
      line_total
    )

    VALUES (
      ?, ?, ?, ?, ?, ?,
      1, 120, 200, 200
    )
    `,
    ).run(
      saleId,
      variant.variant_id,
      variant.product_name,
      variant.barcode,
      variant.size,
      variant.color,
    );

    const cashierReceipt = await invoke(
      cashierClient.event,
      'sales:get-receipt',
      saleId,
    );

    expect(Number(cashierReceipt.items[0].unit_cost)).toBe(0);

    expect(Number(cashierReceipt.items[0].buy_price)).toBe(0);

    const costCashier = createUser(
      'Cost Permission Cashier',
      'cost_permission_cashier',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(costCashier.id, [
      ...getEffectiveUserPermissions(costCashier.id),

      'costs.view',
    ]);

    const costClient = makeClient();

    startAuthSession(costClient.event, costCashier.id);

    const allowedCostSearch = await invoke(
      costClient.event,
      'sales:search-variants',
      'COST-SEC-001',
    );

    expect(Number(allowedCostSearch[0].buy_price)).toBe(120);

    /*
     * الـAdmin يظل يرى التكلفة الحقيقية.
     */
    const admin = findUserByUsername('admin')!;

    const adminClient = makeClient();

    startAuthSession(adminClient.event, admin.id);

    const adminSearch = await invoke(
      adminClient.event,
      'sales:search-variants',
      'COST-SEC-001',
    );

    expect(Number(adminSearch[0].buy_price)).toBe(120);

    const adminReceipt = await invoke(
      adminClient.event,
      'sales:get-receipt',
      saleId,
    );

    expect(Number(adminReceipt.items[0].unit_cost)).toBe(120);
  });

  it('grants admin-domain reads only when the cashier has the explicit custom permission', async () => {
    const cashier = createUser(
      'Custom Permission Cashier',
      'custom_permission_cashier',
      'Cashier5678',
      'cashier',
    );

    const current = getEffectiveUserPermissions(cashier.id);

    /*
     * نمنحه عرض المخزون فقط.
     * بدون costs.view.
     */
    setUserPermissions(cashier.id, [...current, 'inventory.view']);

    createProduct({
      name: 'Protected Inventory Cost',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'INVENTORY-COST-HIDDEN',

          size: 'M',

          color: 'Black',

          buy_price: 120,

          sell_price: 200,

          min_stock: 1,

          opening_qty: 5,
        },
      ],
    });

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    /*
     * يقدر يشوف المخزون،
     * لكن لا يرى التكلفة.
     */
    const inventory = await invoke(event, 'inventory:list-page', {});

    expect(Array.isArray(inventory.rows)).toBe(true);

    const protectedRow = inventory.rows.find(
      (row: any) => row.barcode === 'INVENTORY-COST-HIDDEN',
    );

    expect(protectedRow).toBeTruthy();

    expect(Number(protectedRow.buy_price)).toBe(0);

    expect(Number(protectedRow.average_cost)).toBe(0);

    expect(Number(inventory.summary.totalBuyValue)).toBe(0);

    const analytics = await invoke(event, 'inventory:analytics', {});

    expect(Number(analytics.dead_stock_value_90d)).toBe(0);

    expect(Number(analytics.potential_gross_profit)).toBe(0);

    /*
     * View لا تعني Adjust.
     */
    await expect(
      invoke(event, 'inventory:adjust-stock', {
        variant_id: 1,
        target_stock: 10,
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    /*
     * بعدها نمنحه إدارة المشتريات.
     *
     * purchases.manage تعتمد
     * تلقائيًا على costs.view.
     */
    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'purchases.manage',
    ]);

    expect(getEffectiveUserPermissions(cashier.id)).toContain('costs.view');

    const purchases = await invoke(event, 'purchases:list', {});

    expect(Array.isArray(purchases.rows)).toBe(true);

    /*
     * وبعد منح costs.view
     * يرى تكلفة المخزون الحقيقية.
     */
    const inventoryWithCosts = await invoke(event, 'inventory:list-page', {});

    const visibleCostRow = inventoryWithCosts.rows.find(
      (row: any) => row.barcode === 'INVENTORY-COST-HIDDEN',
    );

    expect(Number(visibleCostRow.buy_price)).toBe(120);

    expect(Number(visibleCostRow.average_cost)).toBe(120);
  });

  it('revokes an operational permission from a cashier immediately', async () => {
    const cashier = createUser(
      'Restricted Sales Cashier',
      'restricted_sales_cashier',
      'Cashier5678',
      'cashier',
    );

    const permissions = getEffectiveUserPermissions(cashier.id).filter(
      (permission) => permission !== 'sales.use',
    );

    setUserPermissions(cashier.id, permissions);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    await expect(
      invoke(event, 'sales:create', {
        items: [],
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');
  });

  it('requires real admin approval to override a customer credit limit', async () => {
    const db = getDb();

    const cashier = createUser(
      'Credit Cashier',
      'credit_cashier',
      'Cashier5678',
      'cashier',
    );

    const approver = createUser(
      'Credit Approver',
      'credit_approver',
      'Admin1234',
      'admin',
    );

    openCashShift({
      opening_counted_amount: 0,

      opened_by: cashier.id,
    });

    createProduct({
      name: 'Credit Product',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'CREDIT-LIMIT-001',

          size: 'M',

          color: 'Black',

          buy_price: 50,

          sell_price: 150,

          min_stock: 1,

          opening_qty: 5,
        },
      ],
    });

    const variant = getVariantByBarcode('CREDIT-LIMIT-001') as any;

    const customerResult = db
      .prepare(
        `
        INSERT INTO customers (
          name,

          phone,

          credit_limit,

          balance
        )

        VALUES (
          'Credit IPC Customer',

          '01088881111',

          100,

          0
        )
        `,
      )
      .run();

    const customerId = Number(customerResult.lastInsertRowid);

    const payload = {
      customer_id: customerId,

      promotion_ids: [],

      sub_total: 150,

      discount_value: 0,

      grand_total: 150,

      paid: 0,

      remaining_amount: 150,

      payment_status: 'unpaid',

      change_amount: 0,

      payment_method: 'cash',

      items: [
        {
          variant_id: variant.variant_id,

          product_name: variant.product_name,

          barcode: variant.barcode,

          size: variant.size,

          color: variant.color,

          quantity: 1,

          unit_price: 150,
        },
      ],
    };

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const blocked = await invoke(
      event,

      'sales:create',

      payload,
    );

    expect(blocked.success).toBe(false);

    expect(blocked.code).toBe('CREDIT_LIMIT_EXCEEDED');

    expect(blocked.credit).toEqual({
      customer_id: customerId,

      credit_limit: 100,

      current_debt: 0,

      additional_debt: 150,

      projected_debt: 150,

      excess_amount: 50,
    });

    expect(
      (
        db
          .prepare(
            `
          SELECT COUNT(*)
            AS count

          FROM sales
          `,
          )
          .get() as {
          count: number;
        }
      ).count,
    ).toBe(0);

    await expect(
      invoke(
        event,

        'sales:create',

        {
          ...payload,

          credit_limit_override_requested: true,

          admin_username: 'credit_approver',

          admin_password: 'wrong-password',
        },
      ),
    ).rejects.toThrow('بيانات اعتماد المدير غير صحيحة');

    const approved = await invoke(
      event,

      'sales:create',

      {
        ...payload,

        credit_limit_override_requested: true,

        admin_username: 'credit_approver',

        admin_password: 'Admin1234',
      },
    );

    expect(approved.success).toBe(true);

    expect(Number(approved.credit_limit_override_approved_by)).toBe(
      approver.id,
    );

    const savedSale = db
      .prepare(
        `
        SELECT
          credit_limit_at_sale,

          customer_balance_before,

          credit_limit_override_approved_by

        FROM sales

        WHERE id = ?
        `,
      )
      .get(approved.saleId) as any;

    expect(Number(savedSale.credit_limit_at_sale)).toBe(100);

    expect(Number(savedSale.customer_balance_before)).toBe(0);

    expect(Number(savedSale.credit_limit_override_approved_by)).toBe(
      approver.id,
    );
  });

  it('returns stock movements instead of inventory rows', async () => {
    createProduct({
      name: 'Movement Product',

      category_id: null,
      image_path: null,
      description: null,

      variants: [
        {
          barcode: 'MOVEMENT-001',

          size: 'M',
          color: 'Black',

          buy_price: 50,
          sell_price: 100,

          min_stock: 1,

          opening_qty: 3,
        },
      ],
    });

    const variant = getVariantByBarcode('MOVEMENT-001') as any;

    const cashier = createUser(
      'Movement Viewer',
      'movement_viewer',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'inventory.view',
    ]);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const result = await invoke(
      event,

      'inventory:movements',

      {
        variant_id: variant.variant_id,
      },
    );

    expect(Array.isArray(result.rows)).toBe(true);

    expect(result.rows.length).toBeGreaterThan(0);

    expect(result.rows[0]).toHaveProperty('signed_quantity');

    expect(
      result.rows.some(
        (row: any) =>
          Number(row.variant_id) === Number(variant.variant_id) &&
          row.reference_type === 'opening_stock',
      ),
    ).toBe(true);
  });

  it('lets purchase managers use supplier and inventory lookup without granting supplier or inventory management', async () => {
    const cashier = createUser(
      'Purchase Manager',
      'purchase_manager',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'purchases.manage',
    ]);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const suppliers = await invoke(event, 'suppliers:list-page', {});

    expect(Array.isArray(suppliers.rows)).toBe(true);

    const inventory = await invoke(event, 'inventory:list-page', {});

    expect(Array.isArray(inventory.rows)).toBe(true);

    await expect(
      invoke(event, 'suppliers:create', {
        name: 'Forbidden Supplier',
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(
      invoke(event, 'inventory:adjust-stock', {
        variant_id: 1,

        target_stock: 1,
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');
  });

  it('keeps sale create update and cancel audit visible in the shift timeline', async () => {
    const admin = findUserByUsername('admin')!;

    const shift = openCashShift({
      opening_counted_amount: 0,

      opened_by: admin.id,
    });

    createProduct({
      name: 'Shift Audit Product',

      category_id: null,

      image_path: null,

      description: null,

      variants: [
        {
          barcode: 'SHIFT-AUDIT-001',

          size: 'M',

          color: 'Black',

          buy_price: 40,

          sell_price: 100,

          min_stock: 1,

          opening_qty: 10,
        },
      ],
    });

    const variant = getVariantByBarcode('SHIFT-AUDIT-001') as any;

    expect(variant).toBeTruthy();

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    /*
     * إنشاء فاتورة.
     */
    const created = await invoke(
      event,

      'sales:create',

      {
        customer_id: null,

        promotion_ids: [],

        sub_total: 100,

        discount_value: 0,

        grand_total: 100,

        paid: 100,

        remaining_amount: 0,

        payment_status: 'paid',

        change_amount: 0,

        payment_method: 'cash',

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 1,

            unit_price: 100,
          },
        ],
      },
    );

    expect(created.success).toBe(true);

    expect(created.shift_id).toBe(shift.id);

    const saleId = Number(created.saleId);

    /*
     * تعديل نفس الفاتورة:
     * 100 -> 200
     */
    const updated = await invoke(
      event,

      'sales:update',

      {
        sale_id: saleId,

        reason: 'تصحيح كمية الفاتورة للاختبار',

        customer_id: null,

        promotion_ids: [],

        sub_total: 200,

        discount_value: 0,

        grand_total: 200,

        paid: 200,

        remaining_amount: 0,

        payment_status: 'paid',

        change_amount: 0,

        payment_method: 'cash',

        items: [
          {
            variant_id: variant.variant_id,

            product_name: variant.product_name,

            barcode: variant.barcode,

            size: variant.size,

            color: variant.color,

            quantity: 2,

            unit_price: 100,
          },
        ],
      },
    );

    expect(updated.success).toBe(true);

    expect(updated.shift_id).toBe(shift.id);

    const invoiceListAfterUpdate = await invoke(
      event,

      'sales:list',

      {
        limit: 50,
        offset: 0,
      },
    );

    const editedInvoiceRow = invoiceListAfterUpdate.rows.find(
      (row: any) => Number(row.id) === saleId,
    );

    expect(editedInvoiceRow).toBeTruthy();

    expect(Number(editedInvoiceRow.update_count || 0)).toBe(1);

    /*
     * Audit Trail بعد التعديل.
     */
    let audit = await invoke(
      event,

      'sales:audit-trail',

      saleId,
    );

    expect(Array.isArray(audit)).toBe(true);

    const createdAudit = audit.find(
      (row: any) => row.action === 'sale_created',
    );

    const updatedAudit = audit.find(
      (row: any) => row.action === 'sale_updated',
    );

    expect(createdAudit).toBeTruthy();

    const savedSeller = getDb()
      .prepare(
        'SELECT salesperson_id, salesperson_name FROM sales WHERE id = ?',
      )
      .get(saleId) as {
      salesperson_id: number;
      salesperson_name: string;
    };

    expect(savedSeller.salesperson_id).toBeGreaterThan(0);
    expect(createdAudit.details.salesperson_id).toBe(
      savedSeller.salesperson_id,
    );
    expect(createdAudit.details.salesperson_name).toBe(
      savedSeller.salesperson_name,
    );

    expect(createdAudit.details.items).toHaveLength(1);

    expect(Number(createdAudit.details.items[0].quantity)).toBe(1);

    expect(Number(createdAudit.details.items[0].line_total)).toBe(100);

    expect(Number(createdAudit.details.paid)).toBe(100);

    expect(Number(createdAudit.details.remaining_amount)).toBe(0);

    expect(createdAudit.details.payment_status).toBe('paid');

    expect(createdAudit.details.payments).toHaveLength(1);

    expect(Number(createdAudit.details.payments[0].amount)).toBe(100);

    expect(updatedAudit).toBeTruthy();

    /*
     * مين نفذ العملية.
     */
    expect(Number(createdAudit.entity_id)).toBe(saleId);

    expect(createdAudit.user_name).toBe(admin.name);

    expect(updatedAudit.user_name).toBe(admin.name);

    /*
     * التوقيت محفوظ.
     */
    expect(String(createdAudit.created_at || '')).not.toBe('');

    expect(String(updatedAudit.created_at || '')).not.toBe('');

    /*
     * سبب التعديل محفوظ.
     */
    expect(updatedAudit.details.reason).toBe('تصحيح كمية الفاتورة للاختبار');

    /*
     * Before / After محفوظين بالكامل.
     */
    expect(Number(updatedAudit.details.before?.sale?.grand_total)).toBe(100);

    expect(Number(updatedAudit.details.after?.sale?.grand_total)).toBe(200);

    expect(updatedAudit.details.before?.items).toHaveLength(1);

    expect(updatedAudit.details.after?.items).toHaveLength(1);

    expect(Number(updatedAudit.details.before?.items?.[0]?.quantity)).toBe(1);

    expect(Number(updatedAudit.details.after?.items?.[0]?.quantity)).toBe(2);

    /*
     * إلغاء الفاتورة.
     */
    const cancelled = await invoke(
      event,

      'sales:cancel',

      {
        sale_id: saleId,

        reason: 'إلغاء فاتورة اختبار الـAudit',
      },
    );

    expect(cancelled.success).toBe(true);

    expect(cancelled.cancelled_shift_id).toBe(shift.id);

    /*
     * Audit Trail بعد الإلغاء.
     */
    audit = await invoke(
      event,

      'sales:audit-trail',

      saleId,
    );

    const cancelledAudit = audit.find(
      (row: any) => row.action === 'sale_cancelled',
    );

    expect(cancelledAudit).toBeTruthy();

    expect(cancelledAudit.user_name).toBe(admin.name);

    expect(cancelledAudit.details.reason).toBe('إلغاء فاتورة اختبار الـAudit');

    expect(Number(cancelledAudit.details.shift_id)).toBe(shift.id);

    expect(Number(cancelledAudit.details.refunded_amount)).toBe(200);

    expect(Number(cancelledAudit.details.restored_items)).toBe(1);

    /*
     * تفاصيل الشفت نفسها لازم ترى
     * إنشاء + تعديل + إلغاء الفاتورة.
     */
    const details = await invoke(
      event,

      'cash-shifts:details',

      shift.id,
    );

    const saleTimeline = details.timeline.filter(
      (row: any) => row.entity === 'sales' && Number(row.entity_id) === saleId,
    );

    const timelineActions = saleTimeline.map((row: any) => row.action);

    expect(timelineActions).toContain('sale_created');

    expect(timelineActions).toContain('sale_updated');

    expect(timelineActions).toContain('sale_cancelled');

    const timelineUpdate = saleTimeline.find(
      (row: any) => row.action === 'sale_updated',
    );

    expect(timelineUpdate).toBeTruthy();

    expect(timelineUpdate.user_name).toBe(admin.name);

    expect(timelineUpdate.details.reason).toBe('تصحيح كمية الفاتورة للاختبار');

    expect(Number(timelineUpdate.details.before?.sale?.grand_total)).toBe(100);

    expect(Number(timelineUpdate.details.after?.sale?.grand_total)).toBe(200);

    const timelineCancel = saleTimeline.find(
      (row: any) => row.action === 'sale_cancelled',
    );

    expect(timelineCancel).toBeTruthy();

    expect(timelineCancel.user_name).toBe(admin.name);

    expect(timelineCancel.details.reason).toBe('إلغاء فاتورة اختبار الـAudit');

    /*
     * الـAdmin لازم يظل شايف تكلفة الصنف الحقيقية
     * داخل Audit Trail وداخل Shift Timeline.
     */
    expect(Number(updatedAudit.details.before?.items?.[0]?.unit_cost)).toBe(40);

    expect(Number(updatedAudit.details.after?.items?.[0]?.unit_cost)).toBe(40);

    expect(Number(timelineUpdate.details.before?.items?.[0]?.unit_cost)).toBe(
      40,
    );

    expect(Number(timelineUpdate.details.after?.items?.[0]?.unit_cost)).toBe(
      40,
    );

    /*
     * مستخدم مسموح له بمراجعة سجل المبيعات
     * وإدارة الشفتات، لكن بدون costs.view.
     *
     * لازم يقدر يشوف نفس الـAudit والـTimeline،
     * لكن تكلفة الشراء لا تتسرب له.
     */
    const auditReviewer = createUser(
      'Cost Protected Audit Reviewer',
      'cost_protected_audit_reviewer',
      'Reviewer5678',
      'cashier',
    );

    const reviewerPermissions = getEffectiveUserPermissions(auditReviewer.id);

    setUserPermissions(auditReviewer.id, [
      ...new Set([...reviewerPermissions, 'sales.history', 'shifts.manage']),
    ]);

    expect(getEffectiveUserPermissions(auditReviewer.id)).not.toContain(
      'costs.view',
    );

    const costSnapshot = {
      items: [
        {
          unit_cost: 40,
          previous_buy_price: 35,
          current_buy_price: 50,
          current_inventory_value: 500,
          old_cost_value: 40,
          new_cost_value: 50,
          quantity: 2,
        },
      ],
    };

    const protectedSnapshot = protectSalesCostData(auditReviewer, costSnapshot);

    expect(protectedSnapshot.items[0]).toEqual({
      unit_cost: 0,
      previous_buy_price: 0,
      current_buy_price: 0,
      current_inventory_value: 0,
      old_cost_value: 0,
      new_cost_value: 0,
      quantity: 2,
    });

    expect(protectSalesCostData(admin, costSnapshot)).toEqual(costSnapshot);

    expect(costSnapshot.items[0].previous_buy_price).toBe(35);

    const reviewerClient = makeClient();

    startAuthSession(reviewerClient.event, auditReviewer.id);

    /*
     * Audit Trail:
     * البيانات الإدارية تظل ظاهرة،
     * لكن تكلفة الشراء تصبح 0.
     */
    const protectedAudit = await invoke(
      reviewerClient.event,

      'sales:audit-trail',

      saleId,
    );

    const protectedUpdatedAudit = protectedAudit.find(
      (row: any) => row.action === 'sale_updated',
    );

    expect(protectedUpdatedAudit).toBeTruthy();

    expect(protectedUpdatedAudit.details.reason).toBe(
      'تصحيح كمية الفاتورة للاختبار',
    );

    expect(
      Number(protectedUpdatedAudit.details.before?.sale?.grand_total),
    ).toBe(100);

    expect(Number(protectedUpdatedAudit.details.after?.sale?.grand_total)).toBe(
      200,
    );

    expect(
      Number(protectedUpdatedAudit.details.before?.items?.[0]?.unit_cost),
    ).toBe(0);

    expect(
      Number(protectedUpdatedAudit.details.after?.items?.[0]?.unit_cost),
    ).toBe(0);

    /*
     * Shift Timeline:
     * نفس الحماية لازم تنطبق عند فتح تفاصيل الشفت.
     */
    const protectedDetails = await invoke(
      reviewerClient.event,

      'cash-shifts:details',

      shift.id,
    );

    const protectedTimelineUpdate = protectedDetails.timeline.find(
      (row: any) =>
        row.entity === 'sales' &&
        Number(row.entity_id) === saleId &&
        row.action === 'sale_updated',
    );

    expect(protectedTimelineUpdate).toBeTruthy();

    expect(protectedTimelineUpdate.details.reason).toBe(
      'تصحيح كمية الفاتورة للاختبار',
    );

    expect(
      Number(protectedTimelineUpdate.details.before?.sale?.grand_total),
    ).toBe(100);

    expect(
      Number(protectedTimelineUpdate.details.after?.sale?.grand_total),
    ).toBe(200);

    expect(
      Number(protectedTimelineUpdate.details.before?.items?.[0]?.unit_cost),
    ).toBe(0);

    expect(
      Number(protectedTimelineUpdate.details.after?.items?.[0]?.unit_cost),
    ).toBe(0);
  });
});
