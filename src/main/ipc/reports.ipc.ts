import { ipcMain } from 'electron';
import { restrictedCashAccountCodes } from '../database/repositories/payment-method-settings.repo';
import { roundFinancial } from '../../shared/money';

import {
  getAdminCashFlowAlerts,
  getAdminDashboardTodaySummary,
  getCashierDashboardSummary,
  getReportsSummary,
} from '../database/repositories/reports.repo';
import {
  optionalDateOnly,
  optionalPositiveInteger,
  requireObjectInput,
} from './input-validation';
import { requireAuthenticatedAdmin, requirePermission } from '../auth-session';

import { getDailyProductSummary } from '../database/repositories/sales-history-report.repo';

export function registerReportsIpc(): void {
  ipcMain.handle('reports:summary', (event, input) => {
    const actor = requirePermission(event, 'reports.view');

    const payload = requireObjectInput(input ?? {}, 'فلتر التقارير');

    const report = getReportsSummary({
      date_from:
        optionalDateOnly(payload.date_from, 'تاريخ بداية التقرير') ?? undefined,

      date_to:
        optionalDateOnly(payload.date_to, 'تاريخ نهاية التقرير') ?? undefined,

      user_id:
        optionalPositiveInteger(payload.user_id, 'رقم المستخدم') ?? undefined,
    });
    if (actor.role === 'admin') return report;
    const restricted = new Set(restrictedCashAccountCodes());
    const cashAccounts = report.cashAccounts.filter(
      (row) => !restricted.has(row.payment_method),
    );
    // ERP_FINANCE_REPORT_PRIVACY_V23H
    const restrictedPaymentMethods = new Set(restricted);

    const aliases: Record<string, string[]> = {
      store_cash: ['cash'],
      owner_bank: ['bank', 'bank_transfer'],
      owner_vodafone: ['wallet'],
      fawry_machine: ['card'],
    };

    for (const code of restricted) {
      for (const alias of aliases[code] ?? []) {
        restrictedPaymentMethods.add(alias);
      }
    }

    const paymentMethods = (
      report.paymentMethods as Array<{
        payment_method: string;
        count: number;
        total: number;
      }>
    ).filter((row) => !restrictedPaymentMethods.has(row.payment_method));

    return {
      ...report,
      paymentMethods,
      cashAccounts,
      cashAccountsTotalBalance: roundFinancial(
        cashAccounts.reduce((sum, row) => sum + row.balance, 0),
      ),
    };
  });

  ipcMain.handle('reports:daily-products', (event, input) => {
    requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input, 'بيانات ملخص منتجات اليوم');

    const businessDate = optionalDateOnly(
      payload.business_date,
      'تاريخ ملخص منتجات اليوم',
    );

    if (!businessDate) {
      throw new Error('تاريخ ملخص منتجات اليوم مطلوب');
    }

    return getDailyProductSummary(businessDate);
  });

  ipcMain.handle('reports:admin-cash-flow-alerts', (event) => {
    requireAuthenticatedAdmin(event);

    return getAdminCashFlowAlerts();
  });

  ipcMain.handle('reports:admin-dashboard-today', (event, input) => {
    requireAuthenticatedAdmin(event);

    const payload = requireObjectInput(input ?? {}, 'بيانات لوحة التحكم');

    const businessDate = optionalDateOnly(
      payload.business_date,
      'تاريخ لوحة التحكم',
    );

    if (!businessDate) {
      throw new Error('تاريخ لوحة التحكم مطلوب');
    }

    return getAdminDashboardTodaySummary(businessDate);
  });

  ipcMain.handle('reports:cashier-dashboard', (event) => {
    const user = requirePermission(event, 'dashboard.view');

    return getCashierDashboardSummary({
      user_id: user.id,
    });
  });
}
