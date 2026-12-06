import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  getSecureWebPreferences,
  hardenAuxiliaryWindow,
} from '../electron-security';
import { requireAuthenticatedUser } from '../auth-session';
import { withReceiptPrintTimeout } from './receipt-print-timeout';
import { getDb } from '../database/db';
import { getEffectiveUserPermissions } from '../database/repositories/user.repo';
import type { PermissionKey } from '../../shared/permissions';
import { assertSalePrintTarget } from '../database/repositories/sale-print.repo';
import {
  finishReceiptCopy,
  getReceiptPrintHistory,
  getReceiptPrintSummary,
  nextReceiptCopy,
  reserveReceiptCopy,
} from '../database/repositories/tracked-receipt-print.repo';
import {
  optionalBooleanValue,
  optionalEnumValue,
  optionalStringValue,
  optionalTrimmedString,
  requireEnumValue,
  requireObjectInput,
  requirePositiveInteger,
} from './input-validation';
import {
  MAX_RECEIPT_COPIES,
  RECEIPT_COUNT_BATCH_LIMIT,
  RECEIPT_KINDS,
  stampTrackedReceipt,
  type ReceiptTarget,
  type ReceiptPrintResult,
} from '../../shared/tracked-receipt-print';

const active = new Set<string>();

const SYSTEM_DEFAULT_PRINTER = '__ERP_SYSTEM_DEFAULT__';

function createReceiptAccess(event: IpcMainInvokeEvent) {
  const actor = requireAuthenticatedUser(event);
  const permissions =
    actor.role === 'admin'
      ? null
      : new Set(getEffectiveUserPermissions(actor.id));
  return {
    actor,
    has: (permission: PermissionKey) =>
      actor.role === 'admin' || Boolean(permissions?.has(permission)),
  };
}

function validateTarget(
  event: IpcMainInvokeEvent,
  payload: Record<string, unknown>,
  access = createReceiptAccess(event),
) {
  const { actor } = access;
  function requireAccess(permission: PermissionKey) {
    if (!access.has(permission))
      throw new Error('غير مصرح لك بتنفيذ هذه العملية');
  }
  const kind = requireEnumValue(payload.kind, RECEIPT_KINDS, 'نوع الإيصال');
  const id = requirePositiveInteger(payload.id, 'رقم الإيصال');
  if (!Number.isSafeInteger(id)) throw new Error('رقم الإيصال غير صحيح');
  const target: ReceiptTarget = { kind, id };
  const db = getDb();
  if (kind === 'shift') {
    const manage = access.has('shifts.manage');
    requireAccess(manage ? 'shifts.manage' : 'shifts.operate_own');
    const shift = db
      .prepare(
        `SELECT opened_by FROM cash_shifts WHERE id = ?
      AND status = 'closed' AND closed_at IS NOT NULL
      AND closing_counted_amount IS NOT NULL AND left_for_next_shift IS NOT NULL`,
      )
      .get(id) as { opened_by: number } | undefined;
    if (!shift || (!manage && Number(shift.opened_by) !== actor.id)) {
      throw new Error('إيصال إغلاق الشفت غير متاح');
    }
  } else {
    requireAccess('sales.history');
    if (kind === 'sale') assertSalePrintTarget(id);
    if (
      kind === 'return' &&
      !db.prepare('SELECT id FROM sale_returns WHERE id = ?').get(id)
    ) {
      throw new Error('المرتجع غير موجود');
    }
    if (
      kind === 'exchange' &&
      !db.prepare('SELECT id FROM sale_exchanges WHERE id = ?').get(id)
    ) {
      throw new Error('الاستبدال غير موجود');
    }
  }
  return { actor, target };
}

export function registerTrackedReceiptPrintIpc(
  hardenHtml: (html: string) => string,
) {
  ipcMain.handle('print:receipt-counts', (event, input: unknown) => {
    const access = createReceiptAccess(event);
    if (!Array.isArray(input) || input.length > RECEIPT_COUNT_BATCH_LIMIT)
      throw new Error('قائمة الإيصالات غير صحيحة');
    const unique = new Map<string, ReceiptTarget>();
    for (const value of input) {
      const { target } = validateTarget(
        event,
        requireObjectInput(value, 'بيانات الإيصال'),
        access,
      );
      unique.set(target.kind + ':' + target.id, target);
    }
    return [...unique.values()].map(getReceiptPrintSummary);
  });

  ipcMain.handle('print:receipt-history', (event, input: unknown) => {
    const payload = requireObjectInput(input, 'بيانات سجل الطباعة');
    const { target } = validateTarget(event, payload);
    const page =
      payload.page == null
        ? 1
        : requirePositiveInteger(payload.page, 'رقم الصفحة');
    if (!Number.isSafeInteger(page)) throw new Error('رقم الصفحة غير صحيح');
    return getReceiptPrintHistory(target, page);
  });

  ipcMain.handle('print:receipt-options', async (event, input: unknown) => {
    const payload = requireObjectInput(input, 'بيانات الإيصال');
    const { target } = validateTarget(event, payload);
    const printers = await withReceiptPrintTimeout(
      event.sender.getPrintersAsync(),
      30_000,
      'انتهت مهلة تحميل الطابعات',
    );
    return {
      nextCopy: nextReceiptCopy(target),
      printers: [
        ...(printers.length > 0
          ? [
              {
                name: SYSTEM_DEFAULT_PRINTER,
                displayName: 'طابعة Windows الافتراضية',
                isDefault: true,
              },
            ]
          : []),
        ...printers.map((printer) => ({
          name: printer.name,
          displayName: printer.displayName || printer.name,
          isDefault: false,
        })),
      ],
    };
  });

  ipcMain.handle(
    'print:receipt-copies',
    async (event, input: unknown): Promise<ReceiptPrintResult> => {
      const payload = requireObjectInput(input, 'بيانات طباعة الإيصال');
      const { target, actor } = validateTarget(event, payload);
      const html = (
        optionalStringValue(payload.html, 'محتوى الإيصال', 5_000_000) ?? ''
      ).trim();
      if (!html) throw new Error('لا يوجد محتوى للطباعة');
      const copies = requirePositiveInteger(payload.copies, 'عدد النسخ');
      if (copies > MAX_RECEIPT_COPIES)
        throw new Error('عدد النسخ أكبر من الحد المسموح');
      const interactive =
        optionalBooleanValue(payload.interactive, 'وضع الطباعة') ?? false;
      const printerName =
        optionalTrimmedString(payload.printerName, 'اسم الطابعة', 1000) ?? '';
      const source =
        optionalEnumValue(
          payload.source,
          ['sale', 'history', 'shift_close'] as const,
          'مصدر الطباعة',
        ) ?? null;
      if (!interactive && copies !== 1)
        throw new Error('الطباعة الصامتة تسمح بنسخة واحدة فقط');
      const key = `${target.kind}:${target.id}`;
      if (active.has(key))
        return {
          ok: false,
          printed: 0,
          requested: copies,
          message: 'جاري طباعة هذا المستند بالفعل',
        };
      active.add(key);
      let win: BrowserWindow | null = null;
      let printed = 0;
      let reserved: number | null = null;
      let dispatched = false;
      let tempPath = '';
      try {
        const printers = await withReceiptPrintTimeout(
          event.sender.getPrintersAsync(),
          30_000,
          'انتهت مهلة تحميل الطابعات',
        );
        const useSystemDefault =
          !printerName || printerName === SYSTEM_DEFAULT_PRINTER;

        if (interactive && !printerName) {
          throw new Error('اختر الطابعة أولاً');
        }

        const printer = useSystemDefault
          ? null
          : printers.find((p) => p.name === printerName);

        if (!printers.length || (!useSystemDefault && !printer)) {
          throw new Error('الطابعة المختارة أو الافتراضية غير متاحة');
        }

        const deviceName = printer?.name ?? '';

        const auditPrinterName = printer?.name ?? 'طابعة Windows الافتراضية';
        win = new BrowserWindow({
          show: false,
          opacity: 0,
          skipTaskbar: true,
          focusable: false,
          backgroundColor: '#ffffff',
          webPreferences: {
            ...getSecureWebPreferences(app.isPackaged),
            backgroundThrottling: false,
          },
        });
        hardenAuxiliaryWindow(win);
        for (let i = 0; i < copies; i += 1) {
          const current = validateTarget(event, payload);
          if (current.actor.id !== actor.id)
            throw new Error('تغير المستخدم أثناء الطباعة');
          // Reserve durably before dispatch. If the process dies after dispatch,
          // this number remains consumed rather than risking a duplicate label.
          const record = reserveReceiptCopy(
            target,
            actor.id,
            interactive ? 'dialog' : 'silent',
            auditPrinterName,
            source,
          );
          reserved = record.id;
          dispatched = false;
          tempPath = path.join(
            os.tmpdir(),
            `erp-tracked-receipt-${randomUUID()}.html`,
          );
          await fs.writeFile(
            tempPath,
            hardenHtml(stampTrackedReceipt(html, record.copy)),
            'utf8',
          );
          await withReceiptPrintTimeout(
            win.loadFile(tempPath),
            30_000,
            'انتهت مهلة تجهيز الإيصال',
          );
          win.showInactive();
          await new Promise<void>((resolve) => setTimeout(resolve, 250));
          // Permissions may change while loading HTML; recheck before dispatch.
          if (validateTarget(event, payload).actor.id !== actor.id)
            throw new Error('تغير المستخدم أثناء الطباعة');
          const contents = win.webContents;
          dispatched = true;
          const result = await withReceiptPrintTimeout(
            new Promise<{ ok: boolean; reason: string }>((resolve) => {
              contents.print(
                {
                  silent: true,
                  deviceName,
                  copies: 1,
                  printBackground: true,
                  usePrinterDefaultPageSize: true,
                  margins: {
                    marginType: 'printableArea',
                  },
                },
                (ok, reason) => resolve({ ok, reason: reason || '' }),
              );
            }),
            90_000,
            'انتهت مهلة تأكيد إرسال النسخة للطابعة',
          );
          if (!result.ok) {
            finishReceiptCopy(target, record.id, false);
            reserved = null;
            throw new Error(result.reason || 'فشل إرسال النسخة للطابعة');
          }
          printed += 1;
          finishReceiptCopy(target, record.id, true);
          reserved = null;
          await fs.unlink(tempPath).catch(() => {});
          tempPath = '';
        }
        return { ok: true, printed, requested: copies };
      } catch (error) {
        let uncertain = reserved !== null && dispatched;
        if (reserved !== null && !dispatched) {
          try {
            finishReceiptCopy(target, reserved, false);
          } catch {
            uncertain = true;
          }
        }
        const reason = uncertain
          ? 'تعذر تأكيد سجل إحدى النسخ. تم حجز رقمها احترازياً؛ راجع سجل العمليات قبل إعادة الطباعة.'
          : error instanceof Error
            ? error.message
            : 'تعذر الطباعة';
        return {
          ok: false,
          printed,
          requested: copies,
          message: `تم إرسال ${printed} من ${copies} نسخة. ${reason}`,
        };
      } finally {
        try {
          if (win && !win.isDestroyed()) win.destroy();
          if (tempPath) await fs.unlink(tempPath).catch(() => {});
        } finally {
          active.delete(key);
        }
      }
    },
  );
}
