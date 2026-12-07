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
import {
  getSessionSettings,
  saveSessionSettings,
} from '../../src/main/database/repositories/session-settings.repo';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';

import {
  createUser,
  findUserByUsername,
  getEffectiveUserPermissions,
  setUserPermissions,
} from '../../src/main/database/repositories/user.repo';

import {
  createCategory,
  toggleCategoryActive,
} from '../../src/main/database/repositories/product.repo';

import { startAuthSession } from '../../src/main/auth-session';

import { registerProductsIpc } from '../../src/main/ipc/products.ipc';

import { registerPromotionsIpc } from '../../src/main/ipc/promotions.ipc';

import { registerSettingsIpc } from '../../src/main/ipc/settings.ipc';

import { registerCashDrawerIpc } from '../../src/main/ipc/cash-drawer.ipc';

import { registerPrintIpc } from '../../src/main/ipc/print.ipc';
import { registerReportsIpc } from '../../src/main/ipc/reports.ipc';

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

describe('IPC security hardening', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });

    registerProductsIpc();
    registerPromotionsIpc();
    registerSettingsIpc();
    registerCashDrawerIpc();
    registerPrintIpc();
    registerReportsIpc();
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

  it('protects session settings and rolls back failed audit', async () => {
    const original = getSessionSettings();
    const db = getDb();

    const anonymous = makeClient();

    const cashier = createUser(
      'Session Cashier',
      'session_cashier',
      'Cashier5678',
      'cashier',
    );

    const cashierClient = makeClient();
    startAuthSession(cashierClient.event, cashier.id);

    const admin = findUserByUsername('admin');

    expect(admin).toBeDefined();

    const adminClient = makeClient();
    startAuthSession(adminClient.event, admin!.id);

    const validSettings = {
      auto_lock_enabled: false,
      idle_minutes: 60,
    };

    try {
      // بدون تسجيل دخول.
      await expect(
        invoke(anonymous.event, 'settings:get-session'),
      ).rejects.toThrow('سجل الدخول أولًا');

      await expect(
        invoke(anonymous.event, 'settings:save-session', validSettings),
      ).rejects.toThrow('سجل الدخول أولًا');

      // الكاشير ممنوع من القراءة والتعديل.
      await expect(
        invoke(cashierClient.event, 'settings:get-session'),
      ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

      await expect(
        invoke(cashierClient.event, 'settings:save-session', validSettings),
      ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

      expect(getSessionSettings()).toEqual(original);

      // رفض مدة غير مدعومة.
      await expect(
        invoke(adminClient.event, 'settings:save-session', {
          auto_lock_enabled: false,
          idle_minutes: 7,
        }),
      ).rejects.toThrow('مدة الجلسة المختارة غير مدعومة');

      expect(getSessionSettings()).toEqual(original);

      // المدير يقدر يحفظ إعدادات صحيحة.
      const saved = await invoke(
        adminClient.event,
        'settings:save-session',
        validSettings,
      );

      expect(saved).toEqual(validSettings);
      expect(getSessionSettings()).toEqual(validSettings);

      const auditBefore = db
        .prepare(
          `
          SELECT user_id
          FROM activity_logs
          WHERE action = 'session_settings_updated'
        `,
        )
        .all() as Array<{ user_id: number }>;

      expect(auditBefore).toEqual([{ user_id: admin!.id }]);

      // نحاكي فشل كتابة سجل المراجعة.
      db.exec(`
        CREATE TEMP TRIGGER reject_session_settings_audit
        BEFORE INSERT ON activity_logs
        WHEN NEW.action = 'session_settings_updated'
        BEGIN
          SELECT RAISE(ABORT, 'audit blocked for test');
        END;
      `);

      await expect(
        invoke(adminClient.event, 'settings:save-session', {
          auto_lock_enabled: true,
          idle_minutes: 5,
        }),
      ).rejects.toThrow('تعذر تسجيل سجل المراجعة');

      // فشل الـAudit لا يغيّر الإعدادات.
      expect(getSessionSettings()).toEqual(validSettings);

      const auditAfter = db
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM activity_logs
          WHERE action = 'session_settings_updated'
        `,
        )
        .get() as { count: number };

      expect(auditAfter.count).toBe(1);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS reject_session_settings_audit');

      saveSessionSettings(original);
    }
  });

  it('requires login for operational reads and receipt printing', async () => {
    const { event } = makeClient();

    await expect(invoke(event, 'products:get-categories', {})).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'promotions:get-active')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'settings:get-receipt-print')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'settings:get-loyalty')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(invoke(event, 'cash-drawer:get-settings')).rejects.toThrow(
      'سجل الدخول أولًا',
    );

    await expect(
      invoke(event, 'print:silent-html', {
        html: '',
      }),
    ).rejects.toThrow('سجل الدخول أولًا');

    await expect(
      invoke(event, 'print:dialog-html', {
        html: '',
      }),
    ).rejects.toThrow('سجل الدخول أولًا');
  });

  it('allows cashier operational reads but hides admin configuration', async () => {
    const hiddenCategory = createCategory({
      name: 'Security Hidden Category',

      description: 'Security test',
    });

    toggleCategoryActive(hiddenCategory.id, 0);

    const cashier = createUser(
      'Security Cashier',
      'security_cashier',
      'Cashier5678',
      'cashier',
    );

    const client = makeClient();

    startAuthSession(client.event, cashier.id);

    /*
     * حتى لو الكاشير طلب
     * includeInactive=true
     * لازم الـIPC يتجاهله.
     */
    const categories = await invoke(client.event, 'products:get-categories', {
      includeInactive: true,
    });

    expect(
      categories.some(
        (category: any) => Number(category.id) === Number(hiddenCategory.id),
      ),
    ).toBe(false);

    /*
     * عمليات إدارة المنتجات
     * Admin only.
     */
    await expect(
      invoke(client.event, 'products:list-page', {}),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    await expect(invoke(client.event, 'products:list', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(
      invoke(client.event, 'products:get-variants', {
        productId: 1,
      }),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    /*
     * الكاشير يعرف العرض النشط
     * لأنه مطلوب في البيع.
     */
    const activePromotion = await invoke(client.event, 'promotions:get-active');

    expect(
      activePromotion === null || typeof activePromotion === 'object',
    ).toBe(true);

    await expect(invoke(client.event, 'promotions:list')).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    await expect(invoke(client.event, 'promotions:get', 1)).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    /*
     * إعدادات تشغيل البيع
     * متاحة للكاشير.
     */
    const receiptSettings = await invoke(
      client.event,
      'settings:get-receipt-print',
    );

    expect(typeof receiptSettings.receipt_silent_print).toBe('boolean');

    const loyaltySettings = await invoke(client.event, 'settings:get-loyalty');

    expect(typeof loyaltySettings.loyalty_enabled).toBe('boolean');

    /*
     * إعدادات الباركود تتطلب صلاحية
     * إدارة المنتجات أو المشتريات.
     *
     * الكاشير العادي لا يمتلك
     * أيًا من الصلاحيتين.
     */
    await expect(
      invoke(client.event, 'settings:get-barcode-print'),
    ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

    /*
     * إلغاء تفعيل البرنامج
     * Admin only.
     */
    await expect(
      invoke(client.event, 'settings:deactivate-app'),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    /*
     * شاشة البيع تحتاج فقط
     * auto-open ولا تحتاج
     * اسم الطابعة.
     */
    const drawerSettings = await invoke(
      client.event,
      'cash-drawer:get-settings',
    );

    expect(drawerSettings.printer_name).toBe('');

    expect(typeof drawerSettings.auto_open_cash_sale).toBe('boolean');

    await expect(
      invoke(client.event, 'cash-drawer:list-printers'),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    /*
     * الكاشير مسموح له بطباعة
     * إيصال، ونستخدم HTML فارغ
     * حتى لا نفتح Printer حقيقي.
     */
    await expect(
      invoke(client.event, 'print:silent-html', {
        html: '',
      }),
    ).rejects.toThrow('لا يوجد محتوى للطباعة');

    const dialogResult = await invoke(client.event, 'print:dialog-html', {
      html: '',
    });

    expect(dialogResult.ok).toBe(false);

    expect(dialogResult.message).toContain('لا يوجد محتوى للطباعة');

    /*
     * PDF export حاليًا خاص
     * بالـAdmin domains.
     */
    await expect(
      invoke(client.event, 'print:save-pdf', {
        html: '<html></html>',
      }),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');
  });

  it('strictly validates print settings before saving', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    const barcodeSettings = await invoke(event, 'settings:get-barcode-print');

    const receiptSettings = await invoke(event, 'settings:get-receipt-print');

    getDb().prepare('DELETE FROM activity_logs').run();

    const beforeSettings = getDb()
      .prepare(
        `
      SELECT key, value
      FROM app_settings
      ORDER BY key ASC
      `,
      )
      .all();

    const invalidAttempts: Array<[string, any]> = [
      [
        'settings:save-barcode-print',
        {
          ...barcodeSettings,
          barcode_auto_print_after_save: 'false',
        },
      ],

      [
        'settings:save-barcode-print',
        {
          ...barcodeSettings,
          barcode_copies: 1.5,
        },
      ],

      [
        'settings:save-barcode-print',
        {
          ...barcodeSettings,
          barcode_name_position: 'sideways',
        },
      ],

      [
        'settings:save-barcode-print',
        {
          ...barcodeSettings,
          barcode_price_align: 'middle',
        },
      ],

      [
        'settings:save-barcode-print',
        {
          ...barcodeSettings,
          barcode_content_offset_x_mm: '2',
        },
      ],

      [
        'settings:save-receipt-print',
        {
          ...receiptSettings,
          receipt_silent_print: 'false',
        },
      ],

      [
        'settings:save-receipt-print',
        {
          ...receiptSettings,
          receipt_paper_size: 'A4',
        },
      ],

      [
        'settings:save-receipt-print',
        {
          ...receiptSettings,
          receipt_width_px: 149,
        },
      ],

      [
        'settings:save-receipt-print',
        {
          ...receiptSettings,
          receipt_padding_top_px: -1,
        },
      ],

      [
        'settings:save-receipt-print',
        {
          ...receiptSettings,
          receipt_font_size_px: 17,
        },
      ],
    ];

    for (const [channel, input] of invalidAttempts) {
      await expect(invoke(event, channel, input)).rejects.toThrow();
    }

    expect(
      getDb()
        .prepare(
          `
        SELECT key, value
        FROM app_settings
        ORDER BY key ASC
        `,
        )
        .all(),
    ).toEqual(beforeSettings);

    expect(getDb().prepare('SELECT * FROM activity_logs').all()).toHaveLength(
      0,
    );

    const validBarcode = await invoke(
      event,
      'settings:save-barcode-print',
      barcodeSettings,
    );

    expect(validBarcode.success).toBe(true);

    const validReceipt = await invoke(
      event,
      'settings:save-receipt-print',
      receiptSettings,
    );

    expect(validReceipt.receipt_paper_size).toBe(
      receiptSettings.receipt_paper_size,
    );
  });

  it('rejects malformed cash drawer settings branding and print payloads', async () => {
    const admin = findUserByUsername('admin')!;

    const { event } = makeClient();

    startAuthSession(event, admin.id);

    await expect(
      invoke(event, 'cash-drawer:save-settings', {
        printer_name: 'Test Printer',

        auto_open_cash_sale: 'false',
      }),
    ).rejects.toThrow();

    const invalidQr = await invoke(event, 'settings:save-store-qr-settings', {
      store_qr_enabled: 'false',

      store_qr_title: 'Invalid QR',

      store_qr_primary_url: 'https://example.com',
    });

    expect(invalidQr.success).toBe(false);

    const invalidTheme = await invoke(
      event,
      'settings:save-app-theme',
      'sepia',
    );

    expect(invalidTheme.success).toBe(false);

    await expect(
      invoke(event, 'print:save-pdf', {
        html: '<html><body>test</body></html>',

        landscape: 'false',
      }),
    ).rejects.toThrow();

    await expect(
      invoke(event, 'print:save-report-pdf', {
        html: '<html><body>test</body></html>',

        landscape: 'false',
      }),
    ).rejects.toThrow();

    await expect(
      invoke(event, 'print:silent-html', {
        html: 12345,
      }),
    ).rejects.toThrow();

    await expect(
      invoke(event, 'print:dialog-html', {
        html: '<html><body>test</body></html>',

        previewWidth: '1000',
      }),
    ).rejects.toThrow();
  });

  it('validates batch receipt counts even for authenticated users', async () => {
    const { event } = makeClient();
    const admin = findUserByUsername('admin')!;
    startAuthSession(event, admin.id);
    await expect(invoke(event, 'print:receipt-counts', [])).resolves.toEqual(
      [],
    );
    await expect(
      invoke(
        event,
        'print:receipt-counts',
        Array.from({ length: 201 }, () => ({ kind: 'sale', id: 1 })),
      ),
    ).rejects.toThrow();
    await expect(
      invoke(event, 'print:receipt-counts', [{ kind: 'sale', id: -1 }]),
    ).rejects.toThrow();
    await expect(
      invoke(event, 'print:receipt-counts', [
        { kind: 'return', id: 999999999 },
      ]),
    ).rejects.toThrow('المرتجع غير موجود');
    await expect(
      invoke(event, 'print:receipt-counts', [{ kind: 'invalid', id: 1 }]),
    ).rejects.toThrow();
  });

  it('does not allow count batches to bypass document permissions', async () => {
    const cashier = createUser(
      'Receipt Count Cashier',
      'receipt_count_cashier',
      'Cashier5678',
      'cashier',
    );

    const denied = [
      'sales.history',
      'sales.returns',
      'sales.exchanges',
      'shifts.manage',
      'shifts.operate_own',
    ];

    setUserPermissions(
      cashier.id,
      getEffectiveUserPermissions(cashier.id).filter(
        (permission) => !denied.includes(permission),
      ),
    );

    const effective = getEffectiveUserPermissions(cashier.id);

    for (const permission of denied) {
      expect(effective).not.toContain(permission);
    }

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    for (const kind of ['sale', 'return', 'exchange', 'shift']) {
      await expect(
        invoke(event, 'print:receipt-counts', [{ kind, id: 1 }]),
      ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');

      await expect(
        invoke(event, 'print:receipt-history', { kind, id: 1 }),
      ).rejects.toThrow('غير مصرح لك بتنفيذ هذه العملية');
    }
  });

  it('requires authentication for receipt count and history reads', async () => {
    const { event } = makeClient();
    await expect(
      invoke(event, 'print:receipt-counts', [{ kind: 'sale', id: 1 }]),
    ).rejects.toThrow();
    await expect(
      invoke(event, 'print:receipt-history', { kind: 'shift', id: 1 }),
    ).rejects.toThrow();
  });

  it('requires authentication for tracked receipt options and printing', async () => {
    const { event } = makeClient();
    await expect(
      invoke(event, 'print:receipt-options', { kind: 'sale', id: 1 }),
    ).rejects.toThrow();
    await expect(
      invoke(event, 'print:receipt-copies', {
        kind: 'sale',
        id: 1,
        html: '<html></html>',
        copies: 2,
        interactive: true,
      }),
    ).rejects.toThrow();
  });

  it('keeps admin cash-flow alerts true admin only', async () => {
    const cashier = createUser(
      'Cash Flow Cashier',
      'cash_flow_cashier',
      'Cashier5678',
      'cashier',
    );

    const cashierPermissions = new Set(getEffectiveUserPermissions(cashier.id));

    cashierPermissions.add('reports.view');

    setUserPermissions(cashier.id, [...cashierPermissions]);

    const cashierClient = makeClient();

    startAuthSession(cashierClient.event, cashier.id);

    await expect(
      invoke(cashierClient.event, 'reports:admin-cash-flow-alerts'),
    ).rejects.toThrow('هذه العملية متاحة لمدير النظام فقط');

    const admin = findUserByUsername('admin')!;

    const adminClient = makeClient();

    startAuthSession(adminClient.event, admin.id);

    const result = await invoke(
      adminClient.event,
      'reports:admin-cash-flow-alerts',
    );

    expect(result.customers.due_today).toBe(0);

    expect(result.suppliers.due_today).toBe(0);

    expect(result.near_term.net).toBe(0);
  });

  it('keeps full administration reads available to admins', async () => {
    const hiddenCategory = createCategory({
      name: 'Admin Hidden Category',

      description: 'Security test',
    });

    toggleCategoryActive(hiddenCategory.id, 0);

    const admin = findUserByUsername('admin')!;

    const client = makeClient();

    startAuthSession(client.event, admin.id);

    const categories = await invoke(client.event, 'products:get-categories', {
      includeInactive: true,
    });

    expect(
      categories.some(
        (category: any) => Number(category.id) === Number(hiddenCategory.id),
      ),
    ).toBe(true);

    const products = await invoke(client.event, 'products:list-page', {});

    expect(Array.isArray(products.rows)).toBe(true);

    const promotions = await invoke(client.event, 'promotions:list');

    expect(Array.isArray(promotions)).toBe(true);

    const barcodeSettings = await invoke(
      client.event,
      'settings:get-barcode-print',
    );

    expect(barcodeSettings).toBeTruthy();

    const drawerSettings = await invoke(
      client.event,
      'cash-drawer:get-settings',
    );

    expect('printer_name' in drawerSettings).toBe(true);

    /*
     * Electron mock يرجع null
     * كنافذة؛ المهم أن الـAdmin
     * عدى الصلاحية.
     */
    const printers = await invoke(client.event, 'cash-drawer:list-printers');

    expect(Array.isArray(printers)).toBe(true);
  });

  it('allows promotion management without granting full product administration', async () => {
    const cashier = createUser(
      'Promotion Manager',
      'promotion_manager',
      'Cashier5678',
      'cashier',
    );

    setUserPermissions(cashier.id, [
      ...getEffectiveUserPermissions(cashier.id),

      'promotions.manage',
    ]);

    const { event } = makeClient();

    startAuthSession(event, cashier.id);

    const promotions = await invoke(event, 'promotions:list');

    expect(Array.isArray(promotions)).toBe(true);

    const products = await invoke(event, 'products:list', {
      search: '',

      includeInactive: true,
    });

    expect(Array.isArray(products)).toBe(true);

    await expect(invoke(event, 'products:list-page', {})).rejects.toThrow(
      'غير مصرح لك بتنفيذ هذه العملية',
    );

    const created = await invoke(event, 'promotions:create', {
      name: 'Permission Promotion',

      type: 'percent',

      value: 10,

      scope_type: 'all',

      product_ids: [],

      duration_hours: null,
    });

    expect(Number(created.promotionId)).toBeGreaterThan(0);
  });
});
