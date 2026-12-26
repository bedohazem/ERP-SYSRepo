import { getPaymentMethodCatalog } from '../database/repositories/payment-method-settings.repo';
import {
  createPendingFinancialAccount,
  updatePendingFinancialAccount,
  deleteUnusedFinancialAccount,
  getFinancialAccount,
  listFinancialAccounts,
} from '../database/repositories/financial-accounts.repo';
import {
  getPaymentMethodSettings,
  savePaymentMethodSettings,
} from '../database/repositories/payment-method-settings.repo';
import { getStoreDateKey, getStoreTimeKey } from '../../shared/business-time';
import { BrowserWindow, app, dialog, ipcMain, nativeImage } from 'electron';
import type {
  IpcMainInvokeEvent,
  OpenDialogOptions,
  SaveDialogOptions,
} from 'electron';
import {
  clearAuthSession,
  requireAuthenticatedAdmin,
  requireAuthenticatedUser,
  requireAnyPermission,
} from '../auth-session';
import { logAction, runCriticalActionWithAudit } from './activity-helper';
import fs from 'node:fs';
import path from 'node:path';
import {
  getBarcodePrintSettings,
  getLoyaltySettings,
  saveBarcodePrintSettings,
  saveLoyaltySettings,
  getAppLicenseStatus,
  activateApp,
  saveAppLogoUrl,
  deactivateApp,
  saveAppName,
  saveStoreContactInfo,
  saveStoreQrSettings,
  getReceiptPrintSettings,
  saveReceiptPrintSettings,
  saveAppTheme,
} from '../database/repositories/settings.repo';
import { getDb, resetDatabaseData } from '../database/db';
import {
  createAutoBackup,
  getAutoBackupInfo,
  setAutoBackupDir,
} from '../database/auto-backup';

import { runVerifiedDatabaseMaintenance } from '../database/database-backup';
import { runDatabaseMaintenanceExclusive } from '../database/database-maintenance-lock';
import { validateErpDatabaseFile } from '../database/backup-integrity';
import {
  optionalBooleanValue,
  requireEnumValue,
  requireObjectInput,
  requireNonNegativeNumber,
  requirePositiveInteger,
  requirePositiveMoney,
  optionalStringValue,
  optionalTrimmedString,
  requireTrimmedString,
} from './input-validation';

import {
  buildSelectiveBackupPackage,
  validateSelectiveBackupPackageV1,
  type SelectiveBackupPackageV1,
} from '../database/selective-backup';

import { restoreSelectiveBackupPackage } from '../database/selective-restore';

import {
  SELECTIVE_BACKUP_SECTION_LABELS,
  normalizeSelectiveBackupSections,
} from '../../shared/selective-backup';
import { resetDatabaseKeepingSelectiveData } from '../database/selective-reset';

import {
  getSessionSettings,
  saveSessionSettings,
} from '../database/repositories/session-settings.repo';

import {
  getSalesDiscountLimit,
  saveSalesDiscountLimit,
} from '../database/repositories/sales-discount-limit.repo';
import { isSessionIdleMinutes } from '../../shared/session-settings';

const APP_THEMES = ['dark', 'light'] as const;

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return 'حدث خطأ غير متوقع';
}

function getDefaultBackupName() {
  const now = Date.now();

  const stamp =
    getStoreDateKey(now) +
    '-' +
    getStoreTimeKey(now).slice(0, 5).replace(/:/g, '-');

  return 'erp-backup-' + stamp + '.db';
}

function getDefaultSelectiveBackupName() {
  const now = Date.now();

  const stamp =
    getStoreDateKey(now) +
    '-' +
    getStoreTimeKey(now).slice(0, 5).replace(/:/g, '-');

  return 'erp-selective-' + stamp + '.erpbackup';
}

const MAX_SELECTIVE_BACKUP_BYTES = 100 * 1024 * 1024;

function readSelectiveBackupFile(filePath: string): SelectiveBackupPackageV1 {
  const stat = fs.statSync(filePath);

  if (!stat.isFile()) {
    throw new Error('ملف النسخة الانتقائية غير صالح');
  }

  if (stat.size > MAX_SELECTIVE_BACKUP_BYTES) {
    throw new Error('ملف النسخة الانتقائية أكبر من الحد المسموح');
  }

  const text = fs.readFileSync(filePath, 'utf8');

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('تعذر قراءة ملف النسخة الانتقائية');
  }

  validateSelectiveBackupPackageV1(parsed);

  return parsed;
}

const pendingSelectiveRestore = new Map<
  number,
  {
    path: string;

    backup: SelectiveBackupPackageV1;

    selected_at: number;
  }
>();

const SELECTIVE_RESTORE_SELECTION_TTL_MS = 15 * 60 * 1000;

function getImageMimeType(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.png') return 'image/png';

  return 'image/png';
}

function updateOpenWindowsIcon(logoUrl: string) {
  if (!logoUrl.startsWith('data:image')) return;

  const image = nativeImage.createFromDataURL(logoUrl);

  if (image.isEmpty()) return;

  const appIcon = image.resize({
    width: 256,
    height: 256,
    quality: 'best',
  });

  BrowserWindow.getAllWindows().forEach((window) => {
    window.setIcon(appIcon);
  });
}

function recheckAdmin(event: IpcMainInvokeEvent, actorId: number) {
  if (requireAuthenticatedAdmin(event) !== actorId) {
    throw new Error('تغيّر المستخدم أثناء العملية، ابدأ العملية من جديد');
  }
}

function getOptionalActorId(event: IpcMainInvokeEvent): number | null {
  try {
    return requireAuthenticatedUser(event).id;
  } catch {
    return null;
  }
}

const BARCODE_ITEM_POSITIONS = [
  'top',
  'top-left',
  'top-right',
  'above_barcode',
  'below_barcode',
  'bottom',
  'bottom-left',
  'bottom-right',
  'hidden',
] as const;

const BARCODE_ITEM_ALIGNS = ['left', 'center', 'right'] as const;

const RECEIPT_PAPER_SIZES = ['80mm', '58mm', 'custom'] as const;

function requirePrintBoolean(value: unknown, label: string) {
  const result = optionalBooleanValue(value, label);

  if (result === undefined) {
    throw new Error(`${label} مطلوبة`);
  }

  return result;
}

function requirePrintNumber(
  value: unknown,
  label: string,
  options?: {
    min?: number;
    max?: number;
    integer?: boolean;
  },
) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} غير صحيح`);
  }

  if (options?.integer && !Number.isInteger(value)) {
    throw new Error(`${label} غير صحيح`);
  }

  if (options?.min !== undefined && value < options.min) {
    throw new Error(`${label} أقل من الحد المسموح`);
  }

  if (options?.max !== undefined && value > options.max) {
    throw new Error(`${label} أكبر من الحد المسموح`);
  }

  return value;
}

function normalizeBarcodePrintSettings(input: unknown) {
  const payload = requireObjectInput(input, 'إعدادات طباعة الباركود');

  return {
    barcode_label_width_mm: requirePrintNumber(
      payload.barcode_label_width_mm,
      'عرض ملصق الباركود',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_label_height_mm: requirePrintNumber(
      payload.barcode_label_height_mm,
      'ارتفاع ملصق الباركود',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_copies: requirePrintNumber(
      payload.barcode_copies,
      'عدد نسخ الباركود',
      {
        min: 1,
        integer: true,
      },
    ),

    barcode_auto_print_after_save: requirePrintBoolean(
      payload.barcode_auto_print_after_save,
      'الطباعة التلقائية للباركود',
    ),

    barcode_content_offset_x_mm: requirePrintNumber(
      payload.barcode_content_offset_x_mm,
      'إزاحة الباركود الأفقية',
    ),

    barcode_content_offset_y_mm: requirePrintNumber(
      payload.barcode_content_offset_y_mm,
      'إزاحة الباركود الرأسية',
    ),

    barcode_store_name_font_size: requirePrintNumber(
      payload.barcode_store_name_font_size,
      'حجم خط اسم المحل',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_store_name_position: requireEnumValue(
      payload.barcode_store_name_position,
      BARCODE_ITEM_POSITIONS,
      'مكان اسم المحل',
    ),

    barcode_store_name_align: requireEnumValue(
      payload.barcode_store_name_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة اسم المحل',
    ),

    barcode_name_font_size: requirePrintNumber(
      payload.barcode_name_font_size,
      'حجم خط اسم المنتج',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_name_position: requireEnumValue(
      payload.barcode_name_position,
      BARCODE_ITEM_POSITIONS,
      'مكان اسم المنتج',
    ),

    barcode_name_align: requireEnumValue(
      payload.barcode_name_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة اسم المنتج',
    ),

    barcode_price_font_size: requirePrintNumber(
      payload.barcode_price_font_size,
      'حجم خط السعر',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_price_position: requireEnumValue(
      payload.barcode_price_position,
      BARCODE_ITEM_POSITIONS,
      'مكان السعر',
    ),

    barcode_price_align: requireEnumValue(
      payload.barcode_price_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة السعر',
    ),

    barcode_size_font_size: requirePrintNumber(
      payload.barcode_size_font_size,
      'حجم خط المقاس',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_size_position: requireEnumValue(
      payload.barcode_size_position,
      BARCODE_ITEM_POSITIONS,
      'مكان المقاس',
    ),

    barcode_size_align: requireEnumValue(
      payload.barcode_size_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة المقاس',
    ),

    barcode_color_font_size: requirePrintNumber(
      payload.barcode_color_font_size,
      'حجم خط اللون',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_color_position: requireEnumValue(
      payload.barcode_color_position,
      BARCODE_ITEM_POSITIONS,
      'مكان اللون',
    ),

    barcode_color_align: requireEnumValue(
      payload.barcode_color_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة اللون',
    ),

    barcode_value_font_size: requirePrintNumber(
      payload.barcode_value_font_size,
      'حجم خط قيمة الباركود',
      {
        min: Number.EPSILON,
      },
    ),

    barcode_value_position: requireEnumValue(
      payload.barcode_value_position,
      BARCODE_ITEM_POSITIONS,
      'مكان قيمة الباركود',
    ),

    barcode_value_align: requireEnumValue(
      payload.barcode_value_align,
      BARCODE_ITEM_ALIGNS,
      'محاذاة قيمة الباركود',
    ),

    barcode_svg_height: requirePrintNumber(
      payload.barcode_svg_height,
      'ارتفاع صورة الباركود',
      {
        min: Number.EPSILON,
      },
    ),
  };
}

function normalizeReceiptPrintSettings(input: unknown) {
  const payload = requireObjectInput(input, 'إعدادات طباعة الفاتورة');

  return {
    receipt_silent_print: requirePrintBoolean(
      payload.receipt_silent_print,
      'الطباعة الصامتة',
    ),

    receipt_paper_size: requireEnumValue(
      payload.receipt_paper_size,
      RECEIPT_PAPER_SIZES,
      'مقاس ورق الفاتورة',
    ),

    receipt_width_px: requirePrintNumber(
      payload.receipt_width_px,
      'عرض الفاتورة',
      {
        min: 150,
        max: 320,
      },
    ),

    receipt_padding_top_px: requirePrintNumber(
      payload.receipt_padding_top_px,
      'الهامش العلوي',
      {
        min: 0,
        max: 60,
      },
    ),

    receipt_padding_right_px: requirePrintNumber(
      payload.receipt_padding_right_px,
      'الهامش الأيمن',
      {
        min: 0,
        max: 60,
      },
    ),

    receipt_padding_bottom_px: requirePrintNumber(
      payload.receipt_padding_bottom_px,
      'الهامش السفلي',
      {
        min: 0,
        max: 60,
      },
    ),

    receipt_padding_left_px: requirePrintNumber(
      payload.receipt_padding_left_px,
      'الهامش الأيسر',
      {
        min: 0,
        max: 60,
      },
    ),

    receipt_font_size_px: requirePrintNumber(
      payload.receipt_font_size_px,
      'حجم خط الفاتورة',
      {
        min: 9,
        max: 16,
      },
    ),
  };
}

function notifyPaymentCatalogChanged() {
  try {
    for (const target of BrowserWindow.getAllWindows()) {
      try {
        if (!target.isDestroyed() && !target.webContents.isDestroyed())
          target.webContents.send('settings:payment-methods-changed');
      } catch (error) {
        console.error('Payment catalogue notification failed:', error);
      }
    }
  } catch (error) {
    console.error('Payment catalogue notification failed:', error);
  }
}
// ERP_FINANCE_LIFECYCLE_V23C
function financialAccountUpdateAction(
  before: ReturnType<typeof getFinancialAccount> | null,
  after: ReturnType<typeof getFinancialAccount>,
) {
  if (before && before.payment_enabled !== after.payment_enabled)
    return after.payment_enabled
      ? 'financial_account_enabled'
      : 'financial_account_disabled';
  return 'financial_account_updated';
}
export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get-payment-catalog', (event) => {
    requireAuthenticatedUser(event);
    return getPaymentMethodCatalog();
  });
  ipcMain.handle('settings:list-financial-accounts', (event) => {
    requireAuthenticatedAdmin(event);
    return listFinancialAccounts();
  });
  ipcMain.handle(
    'settings:create-financial-account',
    (event, input: unknown) => {
      const actorId = requireAuthenticatedAdmin(event);
      const saved = runCriticalActionWithAudit(
        () => createPendingFinancialAccount(input),
        (saved) => ({
          actor_id: actorId,
          action: 'financial_account_created',
          entity: 'financial_accounts',
          entity_id: saved.id,
          details: { after: saved },
        }),
      );
      notifyPaymentCatalogChanged();
      return saved;
    },
  );
  ipcMain.handle(
    'settings:update-financial-account',
    (event, input: unknown) => {
      const actorId = requireAuthenticatedAdmin(event);
      const payload = requireObjectInput(input, 'بيانات الحساب المالي');
      if (
        Object.keys(payload).some(
          (key) => !['code', 'account'].includes(key),
        ) ||
        typeof payload.code !== 'string'
      )
        throw new Error('بيانات الحساب المالي غير صحيحة');
      const code = payload.code;
      let before: ReturnType<typeof getFinancialAccount> | null = null;
      const saved = runCriticalActionWithAudit(
        () => {
          before = getFinancialAccount(code);
          return updatePendingFinancialAccount(code, payload.account);
        },
        (saved) => ({
          actor_id: actorId,
          action: financialAccountUpdateAction(before, saved),
          entity: 'financial_accounts',
          entity_id: saved.id,
          details: { before, after: saved },
        }),
      );
      notifyPaymentCatalogChanged();
      return saved;
    },
  );
  ipcMain.handle(
    'settings:delete-financial-account',
    (event, code: unknown) => {
      const actorId = requireAuthenticatedAdmin(event);
      const removed = runCriticalActionWithAudit(
        () => deleteUnusedFinancialAccount(code),
        (before) => ({
          actor_id: actorId,
          action: 'financial_account_deleted',
          entity: 'financial_accounts',
          entity_id: before.id,
          details: { before },
        }),
      );
      notifyPaymentCatalogChanged();
      return removed;
    },
  );
  // ERP_PAYMENT_METHOD_SETTINGS_V19
  ipcMain.handle('settings:get-payment-methods', (event) => {
    requireAuthenticatedUser(event);
    return getPaymentMethodSettings();
  });
  ipcMain.handle('settings:save-payment-methods', (event, input: unknown) => {
    const actorId = requireAuthenticatedAdmin(event);
    const before = getPaymentMethodSettings();
    const oldAccounts = listFinancialAccounts().filter((row) => row.is_system);
    const saved = runCriticalActionWithAudit(
      () => savePaymentMethodSettings(input),
      (after) => {
        const logs: import('./activity-helper').ActionLogInput[] =
          listFinancialAccounts()
            .filter((row) => row.is_system)
            .flatMap((row) => {
              const old = oldAccounts.find((item) => item.code === row.code);
              if (!old || JSON.stringify(old) === JSON.stringify(row))
                return [];
              return [
                {
                  actor_id: actorId,
                  action: financialAccountUpdateAction(old, row),
                  entity: 'financial_accounts',
                  entity_id: row.id,
                  details: { before: old, after: row },
                },
              ];
            });
        return logs.length
          ? logs
          : [
              {
                actor_id: actorId,
                action: 'payment_method_settings_updated',
                entity: 'settings',
                details: { before, after },
              },
            ];
      },
    );
    try {
      for (const target of BrowserWindow.getAllWindows()) {
        try {
          if (!target.isDestroyed() && !target.webContents.isDestroyed())
            target.webContents.send('settings:payment-methods-changed');
        } catch (error) {
          console.error('Payment method notification failed:', error);
        }
      }
    } catch (error) {
      console.error('Payment method broadcast failed:', error);
    }
    return saved;
  });

  ipcMain.handle('settings:get-session', (event) => {
    requireAuthenticatedAdmin(event);

    return getSessionSettings();
  });

  ipcMain.handle('settings:save-session', (event, input: unknown) => {
    const actorId = requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'إعدادات الجلسة');

    if (typeof payload.auto_lock_enabled !== 'boolean') {
      throw new Error('حالة قفل الجلسة غير صحيحة');
    }

    const idleMinutes = requirePositiveInteger(
      payload.idle_minutes,
      'مدة عدم النشاط',
    );

    if (!isSessionIdleMinutes(idleMinutes)) {
      throw new Error('مدة الجلسة المختارة غير مدعومة');
    }

    const enabled = payload.auto_lock_enabled;

    return runCriticalActionWithAudit(
      () =>
        saveSessionSettings({
          auto_lock_enabled: enabled,
          idle_minutes: idleMinutes,
        }),
      (saved) => ({
        actor_id: actorId,
        action: 'session_settings_updated',
        entity: 'settings',
        entity_id: null,
        details: {
          auto_lock_enabled: saved.auto_lock_enabled,
          idle_minutes: saved.idle_minutes,
        },
      }),
    );
  });

  ipcMain.handle('settings:get-sales-discount-limit', (event) => {
    requireAuthenticatedUser(event);

    return getSalesDiscountLimit();
  });

  ipcMain.handle(
    'settings:save-sales-discount-limit',
    (event, input: unknown) => {
      const actorId = requireAuthenticatedAdmin(event);
      const payload = requireObjectInput(input, 'حد خصم الكاشير');

      if (typeof payload.enabled !== 'boolean') {
        throw new Error('حالة حد خصم الكاشير غير صحيحة');
      }

      const limit = {
        enabled: payload.enabled,
        max_percent: requireNonNegativeNumber(
          payload.max_percent,
          'حد خصم الكاشير',
        ),
      };
      const before = getSalesDiscountLimit();

      return runCriticalActionWithAudit(
        () => saveSalesDiscountLimit(limit),
        (after) => ({
          actor_id: actorId,
          action: 'sales_discount_limit_updated',
          entity: 'settings',
          entity_id: null,
          details: { before, after },
        }),
      );
    },
  );

  ipcMain.handle('settings:get-barcode-print', (event) => {
    requireAnyPermission(event, ['products.manage', 'purchases.manage']);

    return getBarcodePrintSettings();
  });

  ipcMain.handle('settings:save-barcode-print', (event, input: unknown) => {
    const actorId = requireAuthenticatedAdmin(event);

    const settings = normalizeBarcodePrintSettings(input);

    const result = saveBarcodePrintSettings(settings);

    logAction({
      actor_id: actorId,
      action: 'barcode_print_settings_saved',
      entity: 'settings',
      entity_id: null,
      details: {
        description: 'تم تحديث إعدادات طباعة الباركود',
      },
    });

    return result;
  });

  ipcMain.handle('settings:get-receipt-print', (event) => {
    /*
     * الكاشير يحتاج إعدادات مقاس وطباعة الإيصال.
     */
    requireAuthenticatedUser(event);

    return getReceiptPrintSettings();
  });

  ipcMain.handle('settings:save-receipt-print', (event, input: unknown) => {
    const actorId = requireAuthenticatedAdmin(event);

    const settings = normalizeReceiptPrintSettings(input);

    const result = saveReceiptPrintSettings(settings);

    logAction({
      actor_id: actorId,
      action: 'receipt_print_settings_saved',
      entity: 'settings',
      entity_id: null,
      details: {
        description: 'تم تحديث إعدادات طباعة الفاتورة',
      },
    });

    return result;
  });

  ipcMain.handle('settings:get-loyalty', (event) => {
    /*
     * شاشة البيع تحتاج قواعد النقاط.
     */
    requireAuthenticatedUser(event);

    return getLoyaltySettings();
  });

  ipcMain.handle('settings:save-loyalty', (event, input) => {
    const actorId = requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'إعدادات نقاط الولاء');

    const loyaltyEnabled = optionalBooleanValue(
      payload.loyalty_enabled,
      'حالة تفعيل نقاط الولاء',
    );

    if (loyaltyEnabled === undefined) {
      throw new Error('حالة تفعيل نقاط الولاء مطلوبة');
    }

    const settings = {
      loyalty_enabled: loyaltyEnabled,

      loyalty_earn_amount: requirePositiveMoney(
        payload.loyalty_earn_amount,
        'قيمة كسب النقاط',
      ),

      loyalty_earn_points: requirePositiveInteger(
        payload.loyalty_earn_points,
        'عدد النقاط المكتسبة',
      ),

      loyalty_point_value: requirePositiveMoney(
        payload.loyalty_point_value,
        'قيمة النقطة',
      ),

      loyalty_min_redeem_points: requirePositiveInteger(
        payload.loyalty_min_redeem_points,
        'الحد الأدنى لاستخدام النقاط',
      ),
    };

    return runCriticalActionWithAudit(
      () => saveLoyaltySettings(settings),

      () => ({
        actor_id: actorId,

        action: 'loyalty_settings_saved',

        entity: 'settings',

        entity_id: null,

        details: {
          description: 'تم تحديث إعدادات نقاط الولاء',
        },
      }),
    );
  });

  ipcMain.handle('settings:backup-database', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);
      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const options: SaveDialogOptions = {
        title: 'حفظ نسخة احتياطية',
        defaultPath: path.join(
          app.getPath('documents'),
          getDefaultBackupName(),
        ),
        filters: [
          { name: 'SQLite Database', extensions: ['db'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      };

      const result = parentWindow
        ? await dialog.showSaveDialog(parentWindow, options)
        : await dialog.showSaveDialog(options);

      if (result.canceled || !result.filePath) {
        return {
          success: false,
          canceled: true,
          message: 'تم إلغاء حفظ النسخة الاحتياطية',
        };
      }

      const validation = await runVerifiedDatabaseMaintenance(
        async ({ createBackup }) => {
          /*
           * نراجع الجلسة بعد
           * انتظار الـMaintenance Lock.
           */
          recheckAdmin(event, actorId);

          const backupValidation = await createBackup(result.filePath);

          logAction({
            actor_id: actorId,

            action: 'database_backup_created',

            entity: 'settings',

            entity_id: null,

            details: {
              path: result.filePath,

              size: backupValidation.size,

              integrity: 'ok',
            },
          });

          return backupValidation;
        },
      );

      return {
        success: true,
        path: result.filePath,
        validation,
        message: 'تم حفظ النسخة الاحتياطية بنجاح',
      };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:backup-selective', async (event, input: unknown) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const payload = requireObjectInput(input, 'بيانات النسخة الانتقائية');

      if (!Array.isArray(payload.sections)) {
        throw new Error('اختيارات النسخة الانتقائية غير صحيحة');
      }

      const sections = normalizeSelectiveBackupSections(payload.sections);

      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const options: SaveDialogOptions = {
        title: 'حفظ نسخة انتقائية',

        defaultPath: path.join(
          app.getPath('documents'),

          getDefaultSelectiveBackupName(),
        ),

        filters: [
          {
            name: 'ERP Selective Backup',

            extensions: ['erpbackup'],
          },

          {
            name: 'All Files',

            extensions: ['*'],
          },
        ],
      };

      const result = parentWindow
        ? await dialog.showSaveDialog(parentWindow, options)
        : await dialog.showSaveDialog(options);

      if (result.canceled || !result.filePath) {
        return {
          success: false,

          canceled: true,

          message: 'تم إلغاء حفظ النسخة الانتقائية',
        };
      }

      const targetPath = result.filePath.toLowerCase().endsWith('.erpbackup')
        ? result.filePath
        : `${result.filePath}.erpbackup`;

      return await runDatabaseMaintenanceExclusive(async () => {
        /*
         * ممكن نكون استنينا Restore
         * أو Maintenance أخرى،
         * لذلك نعيد التحقق داخل
         * الـcritical section.
         */
        recheckAdmin(event, actorId);

        const appVersion =
          typeof app.getVersion === 'function'
            ? app.getVersion()
            : String(process.env.npm_package_version || 'unknown');

        const backup = buildSelectiveBackupPackage({
          sections,

          appVersion,
        });

        const serialized = JSON.stringify(backup, null, 2);

        fs.writeFileSync(targetPath, serialized, 'utf8');

        const size = Buffer.byteLength(serialized, 'utf8');

        logAction({
          actor_id: actorId,

          action: 'selective_backup_created',

          entity: 'settings',

          entity_id: null,

          details: {
            path: targetPath,

            sections: backup.manifest.sections,

            counts: backup.manifest.counts,

            size,
          },
        });

        return {
          success: true,

          path: targetPath,

          size,

          manifest: backup.manifest,

          message: 'تم حفظ النسخة الانتقائية بنجاح',
        };
      });
    } catch (error) {
      return {
        success: false,

        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:choose-selective-restore', async (event) => {
    try {
      requireAuthenticatedAdmin(event);

      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const options: OpenDialogOptions = {
        title: 'اختيار نسخة انتقائية',

        properties: ['openFile'],

        filters: [
          {
            name: 'ERP Selective Backup',

            extensions: ['erpbackup'],
          },

          {
            name: 'JSON Backup',

            extensions: ['json'],
          },
        ],
      };

      const result = parentWindow
        ? await dialog.showOpenDialog(parentWindow, options)
        : await dialog.showOpenDialog(options);

      if (result.canceled || !result.filePaths[0]) {
        return {
          success: false,

          canceled: true,
        };
      }

      const selectedFile = result.filePaths[0];

      const backup = readSelectiveBackupFile(selectedFile);

      pendingSelectiveRestore.set(event.sender.id, {
        path: selectedFile,

        backup,

        selected_at: Date.now(),
      });

      return {
        success: true,

        file_name: path.basename(selectedFile),

        manifest: backup.manifest,
      };
    } catch (error) {
      return {
        success: false,

        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle(
    'settings:restore-selective',
    async (event, input: unknown) => {
      try {
        const actorId = requireAuthenticatedAdmin(event);

        const pending = pendingSelectiveRestore.get(event.sender.id);

        if (!pending) {
          throw new Error('اختار ملف النسخة الانتقائية أولًا');
        }

        if (
          Date.now() - pending.selected_at >
          SELECTIVE_RESTORE_SELECTION_TTL_MS
        ) {
          pendingSelectiveRestore.delete(event.sender.id);

          throw new Error('انتهت صلاحية اختيار الملف. اختار النسخة مرة أخرى');
        }

        const payload = requireObjectInput(input, 'بيانات الاسترجاع الانتقائي');

        if (!Array.isArray(payload.sections)) {
          throw new Error('اختيارات الاسترجاع غير صحيحة');
        }

        const sections = normalizeSelectiveBackupSections(payload.sections);

        const labels = sections.map(
          (section) => SELECTIVE_BACKUP_SECTION_LABELS[section],
        );

        const parentWindow = BrowserWindow.fromWebContents(event.sender);

        const confirmationOptions = {
          type: 'warning' as const,

          buttons: ['إلغاء', 'استرجاع المحدد'],

          defaultId: 0,

          cancelId: 0,

          title: 'تأكيد الاسترجاع الانتقائي',

          message: 'هل أنت متأكد من استرجاع البيانات المحددة؟',

          detail: `سيتم استرجاع:\n\n${labels
            .map((label) => `• ${label}`)
            .join(
              '\n',
            )}\n\nاسترجاع البيانات الأساسية مصمم للعمل بعد تصفير البرنامج. المستخدمون المسترجعون سيظلون غير مفعلين حتى تعيين كلمة مرور جديدة لهم.`,
        };

        const confirmation = parentWindow
          ? await dialog.showMessageBox(
              parentWindow,

              confirmationOptions,
            )
          : await dialog.showMessageBox(confirmationOptions);

        if (confirmation.response !== 1) {
          return {
            success: false,

            canceled: true,
          };
        }

        const result = await runDatabaseMaintenanceExclusive(async () => {
          /*
           * لو Full Backup / Restore
           * كانت شغالة قبلنا،
           * نتأكد من صلاحية المدير
           * بعد انتظار الـLock.
           */
          recheckAdmin(event, actorId);

          const restoreResult = restoreSelectiveBackupPackage(
            pending.backup,
            sections,
            actorId,
          );

          pendingSelectiveRestore.delete(event.sender.id);

          logAction({
            actor_id: actorId,

            action: 'selective_backup_restored',

            entity: 'settings',

            entity_id: null,

            details: {
              source: pending.path,

              sections: restoreResult.sections,

              counts: restoreResult.counts,

              users_require_password_reset:
                restoreResult.users_require_password_reset,

              stock_units_restored: restoreResult.stock_units_restored,
            },
          });

          return restoreResult;
        });

        return {
          success: true,

          result,

          message:
            result.users_require_password_reset > 0
              ? `تم الاسترجاع بنجاح. يوجد ${result.users_require_password_reset} مستخدم مسترجع يحتاج تعيين كلمة مرور وتفعيل من شاشة المستخدمين.`
              : 'تم الاسترجاع الانتقائي بنجاح',
        };
      } catch (error) {
        return {
          success: false,

          message: getErrorMessage(error),
        };
      }
    },
  );

  ipcMain.handle(
    'settings:reset-keeping-selective',
    async (event, input: unknown) => {
      try {
        const actorId = requireAuthenticatedAdmin(event);

        const payload = requireObjectInput(input, 'بيانات التصفير الانتقائي');

        if (!Array.isArray(payload.sections)) {
          throw new Error('اختيارات البيانات المطلوب الاحتفاظ بها غير صحيحة');
        }

        const sections = normalizeSelectiveBackupSections(payload.sections);

        const labels = sections.map(
          (section) => SELECTIVE_BACKUP_SECTION_LABELS[section],
        );

        const actorSnapshot = getDb()
          .prepare(
            `
              SELECT
                name,
                username

              FROM users

              WHERE id = ?

              LIMIT 1
              `,
          )
          .get(actorId) as
          | {
              name: string;

              username: string;
            }
          | undefined;

        const parentWindow = BrowserWindow.fromWebContents(event.sender);

        /*
         * Full Safety Backup إجباري.
         *
         * لو المستخدم غير رأيه
         * بعدين يقدر يرجع كل حاجة.
         */
        const saveOptions: SaveDialogOptions = {
          title: 'حفظ نسخة الأمان الكاملة قبل التصفير الانتقائي',

          defaultPath: path.join(
            app.getPath('documents'),

            getDefaultBackupName(),
          ),

          filters: [
            {
              name: 'SQLite Database',

              extensions: ['db'],
            },

            {
              name: 'Backup Files',

              extensions: ['bak'],
            },

            {
              name: 'All Files',

              extensions: ['*'],
            },
          ],
        };

        const saveResult = parentWindow
          ? await dialog.showSaveDialog(parentWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);

        if (saveResult.canceled || !saveResult.filePath) {
          return {
            success: false,

            canceled: true,

            message:
              'تم إلغاء العملية لأن نسخة الأمان الكاملة إلزامية قبل التصفير',
          };
        }

        recheckAdmin(event, actorId);

        const confirmationOptions = {
          type: 'warning' as const,

          buttons: ['إلغاء', 'تصفير مع الاحتفاظ بالمحدد'],

          defaultId: 0,

          cancelId: 0,

          title: 'تصفير انتقائي',

          message: 'سيتم تصفير النظام مع الاحتفاظ بالبيانات التي اخترتها',

          detail: `سيتم الاحتفاظ بـ:\n\n${labels
            .map((label) => `✓ ${label}`)
            .join(
              '\n',
            )}\n\n✓ حساب المدير الحالي سيظل محفوظًا تلقائيًا.\n\nسيتم حذف باقي بيانات التشغيل والتاريخ غير المحدد.\n\nسيتم إنشاء Full Safety Backup قبل التنفيذ، ولو حدث خطأ أثناء التصفير أو الاسترجاع سيتم عمل Rollback تلقائي للعملية.`,
        };

        const confirmation = parentWindow
          ? await dialog.showMessageBox(
              parentWindow,

              confirmationOptions,
            )
          : await dialog.showMessageBox(confirmationOptions);

        if (confirmation.response !== 1) {
          return {
            success: false,

            canceled: true,

            message: 'تم إلغاء التصفير الانتقائي',
          };
        }

        recheckAdmin(event, actorId);

        const safetyBackupPath = saveResult.filePath;

        const appVersion =
          typeof app.getVersion === 'function'
            ? app.getVersion()
            : String(process.env.npm_package_version || 'unknown');

        const result = await runVerifiedDatabaseMaintenance(
          async ({ createBackup }) => {
            recheckAdmin(event, actorId);

            const safetyValidation = await createBackup(safetyBackupPath);

            /*
             * الـBackup ممكن تاخد وقت،
             * فنراجع المدير مرة أخرى
             * قبل المسح الفعلي.
             */
            recheckAdmin(event, actorId);

            const resetResult = resetDatabaseKeepingSelectiveData({
              sections,

              actorId,

              appVersion,
            });

            logAction({
              actor_id: actorId,

              action: 'database_selective_reset',

              entity: 'settings',

              entity_id: null,

              details: {
                sections: resetResult.sections,

                counts: resetResult.manifest.counts,

                safety_backup: safetyBackupPath,

                safety_backup_size: safetyValidation.size,

                safety_backup_integrity: 'ok',

                preserved_admin: resetResult.preserved_admin.username,

                previous_actor_name: actorSnapshot?.name ?? null,

                stock_units_restored: resetResult.restore.stock_units_restored,

                users_require_password_reset:
                  resetResult.restore.users_require_password_reset,
              },
            });

            return resetResult;
          },
        );

        /*
         * المدير محفوظ لكن نجبر
         * Login جديد بعد العملية.
         */
        clearAuthSession(event);

        return {
          success: true,

          requires_relogin: true,

          requires_setup: false,

          safetyBackupPath,

          result,

          message:
            result.restore.users_require_password_reset > 0
              ? `تم التصفير مع الاحتفاظ بالبيانات المحددة بنجاح. يوجد ${result.restore.users_require_password_reset} مستخدم مسترجع يحتاج تعيين كلمة مرور وتفعيل.`
              : 'تم تصفير النظام والاحتفاظ بالبيانات المحددة بنجاح',
        };
      } catch (error) {
        return {
          success: false,

          message: getErrorMessage(error),
        };
      }
    },
  );

  ipcMain.handle('settings:restore-database', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const actorSnapshot = getDb()
        .prepare(
          `
            SELECT
              name,
              username

            FROM users

            WHERE id = ?

            LIMIT 1
            `,
        )
        .get(actorId) as
        | {
            name: string;
            username: string;
          }
        | undefined;

      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const options: OpenDialogOptions = {
        title: 'اختيار نسخة احتياطية للاسترجاع',

        properties: ['openFile'],

        filters: [
          {
            name: 'SQLite Database / Backup',

            extensions: ['db', 'bak'],
          },

          {
            name: 'All Files',

            extensions: ['*'],
          },
        ],
      };

      const result = parentWindow
        ? await dialog.showOpenDialog(parentWindow, options)
        : await dialog.showOpenDialog(options);

      if (result.canceled || !result.filePaths[0]) {
        return {
          success: false,
          canceled: true,

          message: 'تم إلغاء استرجاع النسخة الاحتياطية',
        };
      }

      const selectedFile = result.filePaths[0];

      /*
       * Validation قبل حتى
       * إظهار Confirm النهائي.
       */
      const validation = validateErpDatabaseFile(selectedFile);

      recheckAdmin(event, actorId);

      const confirmOptions = {
        type: 'warning' as const,

        buttons: ['إلغاء', 'استرجاع النسخة'],

        defaultId: 0,
        cancelId: 0,

        title: 'تأكيد استرجاع قاعدة البيانات',

        message: 'هل أنت متأكد من استرجاع هذه النسخة؟',

        detail: `سيتم استبدال بيانات البرنامج الحالية بالكامل.\n\nحجم النسخة: ${(validation.size / 1024 / 1024).toFixed(2)} MB\n\nسيتم إنشاء نسخة أمان تلقائية من البيانات الحالية قبل الاسترجاع، وسيتم الرجوع إليها تلقائيًا إذا فشل الاسترجاع.`,
      };

      const confirmation = parentWindow
        ? await dialog.showMessageBox(parentWindow, confirmOptions)
        : await dialog.showMessageBox(confirmOptions);

      if (confirmation.response !== 1) {
        return {
          success: false,
          canceled: true,

          message: 'تم إلغاء استرجاع النسخة الاحتياطية',
        };
      }

      const restored = await runVerifiedDatabaseMaintenance(
        async ({ restoreDatabase }) => {
          /*
           * مهم: الفحص بعد انتظار
           * الـLock وقبل تبديل DB.
           */
          recheckAdmin(event, actorId);

          const restoreResult = await restoreDatabase(selectedFile);

          /*
           * الـAudit يتم قبل فك
           * Maintenance Lock.
           */
          logAction({
            actor_id: null,

            action: 'database_restored',

            entity: 'settings',

            entity_id: null,

            details: {
              restored_from: selectedFile,

              safety_backup: restoreResult.safetyBackupPath,

              previous_actor_id: actorId,

              previous_actor_name: actorSnapshot?.name || null,

              previous_actor_username: actorSnapshot?.username || null,

              source_size: validation.size,

              integrity: 'ok',
            },
          });

          return restoreResult;
        },
      );

      /*
       * User table قد تكون تغيرت.
       * Session القديمة غير صالحة.
       */
      clearAuthSession(event);

      return {
        success: true,

        path: selectedFile,

        safetyBackupPath: restored.safetyBackupPath ?? undefined,

        requires_relogin: true,

        validation,

        message: 'تم استرجاع النسخة الاحتياطية والتحقق من سلامتها بنجاح',
      };
    } catch (error) {
      return {
        success: false,

        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:reset-database', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);
      const actorSnapshot = getDb()
        .prepare(
          `
            SELECT
              name,
              username

            FROM users

            WHERE id = ?

            LIMIT 1
            `,
        )
        .get(actorId) as
        | {
            name: string;
            username: string;
          }
        | undefined;
      const parentWindow = BrowserWindow.fromWebContents(event.sender);
      const saveResult = parentWindow
        ? await dialog.showSaveDialog(parentWindow, {
            title: 'اختيار مكان حفظ نسخة الأمان قبل التصفير',
            defaultPath: path.join(
              app.getPath('documents'),
              getDefaultBackupName(),
            ),
            filters: [
              { name: 'SQLite Database', extensions: ['db'] },
              { name: 'Backup Files', extensions: ['bak'] },
              { name: 'All Files', extensions: ['*'] },
            ],
          })
        : await dialog.showSaveDialog({
            title: 'اختيار مكان حفظ نسخة الأمان قبل التصفير',
            defaultPath: path.join(
              app.getPath('documents'),
              getDefaultBackupName(),
            ),
            filters: [
              { name: 'SQLite Database', extensions: ['db'] },
              { name: 'Backup Files', extensions: ['bak'] },
              { name: 'All Files', extensions: ['*'] },
            ],
          });

      if (saveResult.canceled || !saveResult.filePath) {
        return {
          success: false,
          canceled: true,
          message: 'تم إلغاء التصفير لأنك لم تختر مكان حفظ نسخة الأمان',
        };
      }

      recheckAdmin(event, actorId);

      const safetyBackupPath = saveResult.filePath;
      const confirmResult = parentWindow
        ? await dialog.showMessageBox(parentWindow, {
            type: 'warning',
            buttons: ['إلغاء', 'تصفير البرنامج'],
            defaultId: 0,
            cancelId: 0,
            title: 'تصفير البرنامج',
            message: 'هل أنت متأكد من تصفير البرنامج؟',
            detail:
              'سيتم مسح كل بيانات التشغيل نهائيًا: المستخدمين والصلاحيات وسجل النشاط والشفتات وفروق الشفتات والمصروفات والالتزامات وحركات النقد والمبيعات والمرتجعات والاستبدالات والعملاء والموردين والمشتريات وأوامر الشراء والجرد والمنتجات والمخزون. سيتم إنشاء نسخة أمان قبل المسح، وبعد التصفير سيطلب النظام إنشاء حساب مدير جديد.',
          })
        : await dialog.showMessageBox({
            type: 'warning',
            buttons: ['إلغاء', 'تصفير البرنامج'],
            defaultId: 0,
            cancelId: 0,
            title: 'تصفير البرنامج',
            message: 'هل أنت متأكد من تصفير البرنامج؟',
            detail:
              'سيتم مسح كل بيانات التشغيل نهائيًا: المستخدمين والصلاحيات وسجل النشاط والشفتات وفروق الشفتات والمصروفات والالتزامات وحركات النقد والمبيعات والمرتجعات والاستبدالات والعملاء والموردين والمشتريات وأوامر الشراء والجرد والمنتجات والمخزون. سيتم إنشاء نسخة أمان قبل المسح، وبعد التصفير سيطلب النظام إنشاء حساب مدير جديد.',
          });

      if (confirmResult.response !== 1) {
        return {
          success: false,
          canceled: true,
          message: 'تم إلغاء تصفير البرنامج',
        };
      }

      recheckAdmin(event, actorId);

      await runVerifiedDatabaseMaintenance(async ({ createBackup }) => {
        recheckAdmin(event, actorId);

        const safetyValidation = await createBackup(safetyBackupPath);

        recheckAdmin(event, actorId);

        resetDatabaseData();

        logAction({
          actor_id: null,

          action: 'database_reset',

          entity: 'settings',

          entity_id: null,

          details: {
            safety_backup: safetyBackupPath,

            previous_actor_id: actorId,

            previous_actor_name: actorSnapshot?.name || null,

            safety_backup_size: safetyValidation.size,

            safety_backup_integrity: 'ok',

            previous_actor_username: actorSnapshot?.username || null,
          },
        });
      });

      clearAuthSession(event);

      return {
        success: true,
        requires_setup: true,
        safetyBackupPath,
        message: 'تم تصفير البرنامج بنجاح',
      };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:get-auto-backup-info', (event) => {
    requireAuthenticatedAdmin(event);
    return getAutoBackupInfo();
  });

  ipcMain.handle('settings:choose-auto-backup-dir', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const result = parentWindow
        ? await dialog.showOpenDialog(parentWindow, {
            title: 'اختيار مكان النسخ التلقائي',
            properties: ['openDirectory', 'createDirectory'],
          })
        : await dialog.showOpenDialog({
            title: 'اختيار مكان النسخ التلقائي',
            properties: ['openDirectory', 'createDirectory'],
          });

      if (result.canceled || !result.filePaths[0]) {
        return {
          success: false,
          canceled: true,
        };
      }

      recheckAdmin(event, actorId);
      setAutoBackupDir(result.filePaths[0]);
      const backup = await createAutoBackup('manual');
      const info = backup.info || getAutoBackupInfo();

      logAction({
        actor_id: actorId,
        action: 'auto_backup_dir_changed',
        entity: 'settings',
        entity_id: null,
        details: {
          path: result.filePaths[0],
          backup,
        },
      });

      return {
        success: true,
        info,
        backup,
        message: 'تم اختيار مكان النسخ التلقائي بنجاح',
      };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:run-auto-backup-now', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const result = await createAutoBackup('manual');

      logAction({
        actor_id: actorId,
        action: 'auto_backup_run_now',
        entity: 'settings',
        entity_id: null,
        details: result,
      });

      return result;
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:get-license-status', () => {
    return getAppLicenseStatus();
  });

  ipcMain.handle('settings:activate-app', (event, code: unknown) => {
    const activationCode = requireTrimmedString(code, 'كود التفعيل', 20_000);

    const result = activateApp(activationCode);

    if (result?.success !== false) {
      logAction({
        actor_id: getOptionalActorId(event),
        action: 'app_activated',
        entity: 'settings',
        entity_id: null,
        details: {
          description: 'تم تفعيل البرنامج',
        },
      });
    }

    return result;
  });

  ipcMain.handle('settings:deactivate-app', (event) => {
    const actorId = requireAuthenticatedAdmin(event);

    const result = deactivateApp();

    if (result?.success !== false) {
      logAction({
        actor_id: actorId,
        action: 'app_deactivated',
        entity: 'settings',
        entity_id: null,
        details: {
          description: 'تم إلغاء تفعيل البرنامج',
        },
      });
    }

    return result;
  });

  ipcMain.handle('settings:save-app-logo-url', (event, url: unknown) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const cleanUrl =
        optionalStringValue(url, 'صورة التطبيق', 10_000_000) ?? '';

      const saved = saveAppLogoUrl(cleanUrl);

      if (String(cleanUrl || '').startsWith('data:image')) {
        updateOpenWindowsIcon(cleanUrl);
      }

      logAction({
        actor_id: actorId,
        action: 'app_logo_saved',
        entity: 'settings',
        entity_id: null,
        details: {
          has_logo: Boolean(String(cleanUrl || '').trim()),
        },
      });
      return saved;
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:choose-app-logo', async (event) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);
      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      const result = parentWindow
        ? await dialog.showOpenDialog(parentWindow, {
            title: 'اختيار صورة التطبيق',
            properties: ['openFile'],
            filters: [
              { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
            ],
          })
        : await dialog.showOpenDialog({
            title: 'اختيار صورة التطبيق',
            properties: ['openFile'],
            filters: [
              { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
            ],
          });

      if (result.canceled || !result.filePaths[0]) {
        return {
          success: false,
          canceled: true,
        };
      }

      const selectedPath = result.filePaths[0];
      const mimeType = getImageMimeType(selectedPath);
      const buffer = fs.readFileSync(selectedPath);

      const logoUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;

      const saved = saveAppLogoUrl(logoUrl);
      updateOpenWindowsIcon(logoUrl);
      logAction({
        actor_id: actorId,
        action: 'app_logo_saved',
        entity: 'settings',
        entity_id: null,
        details: {
          file_name: path.basename(selectedPath),
          has_logo: true,
        },
      });

      return {
        success: true,
        logoUrl,
        status: saved.status,
      };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:save-app-name', (event, name: unknown) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const cleanName = optionalTrimmedString(name, 'اسم التطبيق', 200) ?? '';

      const saved = saveAppName(cleanName);

      BrowserWindow.getAllWindows().forEach((window) => {
        window.setTitle(saved.status.app_name || 'ERP Store');
      });
      logAction({
        actor_id: actorId,
        action: 'app_name_saved',
        entity: 'settings',
        entity_id: null,
        details: {
          name: saved.status.app_name,
        },
      });
      return saved;
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle(
    'settings:save-store-contact-info',
    (event, phone: unknown, address: unknown) => {
      try {
        const actorId = requireAuthenticatedAdmin(event);

        const cleanPhone =
          optionalTrimmedString(phone, 'هاتف المحل', 100) ?? '';

        const cleanAddress =
          optionalTrimmedString(address, 'عنوان المحل', 1000) ?? '';

        const saved = saveStoreContactInfo(cleanPhone, cleanAddress);

        logAction({
          actor_id: actorId,
          action: 'store_contact_info_saved',
          entity: 'settings',
          entity_id: null,
          details: {
            phone,
            address,
          },
        });

        return saved;
      } catch (error) {
        return {
          success: false,
          message: getErrorMessage(error),
        };
      }
    },
  );

  ipcMain.handle('settings:save-store-qr-settings', (event, input: unknown) => {
    try {
      const actorId = requireAuthenticatedAdmin(event);

      const raw = requireObjectInput(input, 'إعدادات QR');

      const enabled = optionalBooleanValue(
        raw.store_qr_enabled,
        'حالة تفعيل QR',
      );

      if (enabled === undefined) {
        throw new Error('حالة تفعيل QR مطلوبة');
      }

      const payload = {
        store_qr_enabled: enabled,

        store_qr_title:
          optionalTrimmedString(raw.store_qr_title, 'عنوان QR', 500) ?? '',

        store_qr_primary_url:
          optionalTrimmedString(raw.store_qr_primary_url, 'رابط QR', 2000) ??
          '',
      };

      const saved = saveStoreQrSettings(payload);

      logAction({
        actor_id: actorId,
        action: 'store_qr_settings_saved',
        entity: 'settings',
        entity_id: null,
        details: payload,
      });

      return saved;
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });

  ipcMain.handle('settings:save-app-theme', (event, theme: unknown) => {
    try {
      const actorId = requireAuthenticatedUser(event).id;

      const cleanTheme = requireEnumValue(theme, APP_THEMES, 'مظهر التطبيق');

      const saved = saveAppTheme(cleanTheme);

      logAction({
        actor_id: actorId,
        action: 'app_theme_saved',
        entity: 'settings',
        entity_id: null,
        details: {
          theme: cleanTheme,
        },
      });

      return saved;
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  });
}
