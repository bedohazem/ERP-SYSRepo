import { describe, expect, it } from 'vitest';

import {
  formatActivityDetails,
  getActivityActionLabel,
  getActivityEntityLabel,
  findActivityActionsByArabicName,
} from '../../src/renderer/utils/activity-log';

describe('activity log Arabic display', () => {
  it('translates supplier and system operations', () => {
    expect(getActivityActionLabel('supplier_advance_updated')).toBe(
      'تعديل دفعة مقدمة للمورد',
    );

    expect(getActivityActionLabel('supplier_opening_balance_created')).toBe(
      'تسجيل رصيد افتتاحي للمورد',
    );

    expect(getActivityActionLabel('purchase_order_received')).toBe(
      'استلام أمر شراء',
    );

    expect(getActivityActionLabel('selective_backup_restored')).toBe(
      'استرجاع نسخة احتياطية انتقائية',
    );

    expect(getActivityEntityLabel('supplier_account_credits')).toBe(
      'الأرصدة الدائنة للموردين',
    );
  });

  it('finds actions using their displayed Arabic names', () => {
    const actions = findActivityActionsByArabicName('دفعة مقدمة');

    expect(actions).toContain('supplier_advance_created');
    expect(actions).toContain('supplier_advance_updated');
    expect(actions).toContain('supplier_advance_cancelled');

    expect(findActivityActionsByArabicName('استلام أمر شراء')).toContain(
      'purchase_order_received',
    );

    expect(findActivityActionsByArabicName('')).toEqual([]);
  });

  it('translates known activity actions', () => {
    expect(getActivityActionLabel('supplier_payment_recorded')).toBe(
      'تسجيل دفعة مورد',
    );

    expect(getActivityActionLabel('expense_cancelled')).toBe('إلغاء مصروف');

    expect(getActivityActionLabel('cash_day_close_updated')).toBe(
      'تعديل تقفيل يوم',
    );

    expect(getActivityActionLabel('inventory_stock_adjusted')).toBe(
      'تسوية مخزون',
    );

    expect(getActivityActionLabel('cash_shift_opened')).toBe('فتح شفت');

    expect(getActivityEntityLabel('cash_shifts')).toBe('الشفتات');

    expect(getActivityEntityLabel('inventory')).toBe('المخزون');
  });

  it('does not expose unknown backend action names', () => {
    expect(getActivityActionLabel('unknown_backend_action')).toBe(
      'عملية أخرى بالنظام',
    );

    expect(getActivityEntityLabel('unknown_backend_entity')).toBe('قسم آخر');
  });

  it('formats nested details in Arabic without raw backend keys', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        before: {
          total_amount: 500,
          payment_method: 'store_cash',
        },

        after: {
          total_amount: 450,
          payment_method: 'owner_cash',
        },

        old_amount: 500,
        new_amount: 450,
      }),
    );

    expect(result).toContain('قبل التعديل');

    expect(result).toContain('بعد التعديل');

    expect(result).toContain('الإجمالي');

    expect(result).toContain('كاش درج المحل');

    expect(result).not.toContain('before');

    expect(result).not.toContain('after');

    expect(result).not.toContain('total_amount');

    expect(result).not.toContain('payment_method');
  });

  it('translates backend values', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        direction: 'out',
        payment_status: 'partial',
        type: 'supplier_payment',
        is_active: 1,
        shift_id: 12,
      }),
    );

    expect(result).toContain('خارج');
    expect(result).toContain('مدفوع جزئيًا');
    expect(result).toContain('دفعة مورد');
    expect(result).toContain('نعم');
    expect(result).toContain('رقم الشفت');
  });
});

describe('activity log expanded details', () => {
  it('shows actual payment allocations and items', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        allocations: [
          { sale_id: 20, amount: 150 },
          { sale_id: 21, amount: 50 },
        ],
        items: [{ product_name: 'منتج اختبار', quantity: 2, unit_price: 100 }],
      }),
      true,
    );

    expect(result).toContain('منتج اختبار');
    expect(result).toContain('150 ج.م');
    expect(result).toContain('50 ج.م');
    expect(result).toContain('رقم فاتورة البيع: 20');
    expect(result).toContain('الكمية: 2');
  });

  it('separates historical snapshots', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        before: { sale: { grand_total: 250 } },
        after: { sale: { grand_total: 205 } },
      }),
      true,
    );

    expect(result).toContain('قبل التعديل');
    expect(result).toContain('بعد التعديل');
    expect(result).toContain('250 ج.م');
    expect(result).toContain('205 ج.م');
  });

  it('does not format identifiers as money', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        closing_variance_id: 12,
        closed_by: 5,
        close_reason: 'إغلاق طارئ',
        closing_difference: 50,
      }),
      true,
    );

    expect(result).not.toContain('12 ج.م');
    expect(result).not.toContain('5 ج.م');
    expect(result).toContain('إغلاق طارئ');
    expect(result).toContain('50 ج.م');
  });

  it('preserves unknown details and historical source paths', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        extra_reference: 123,
        source: 'backup.db',
      }),
      true,
    );

    expect(result).toContain('extra_reference');
    expect(result).toContain('123');
    expect(result).toContain('backup.db');
  });

  it('does not display password fields in either view', () => {
    const input = JSON.stringify({
      username: 'admin',
      password: 'private-value',
      before: { password_hash: 'private-hash' },
    });

    for (const expanded of [false, true]) {
      const result = formatActivityDetails(input, expanded);

      expect(result).not.toContain('private-value');
      expect(result).not.toContain('private-hash');
      expect(result).toContain('admin');
    }
  });
});

describe('activity discount formatting', () => {
  it('distinguishes percentage and monetary promotion values', () => {
    const input = JSON.stringify({
      before: {
        type: 'percent',
        value: 10,
      },
      after: {
        type: 'fixed_per_item',
        value: 25,
      },
    });

    for (const expanded of [false, true]) {
      const result = formatActivityDetails(input, expanded);

      expect(result).toContain('10%');
      expect(result).toContain('25 ج.م');
    }
  });

  it('formats exchange discount input according to its type', () => {
    const result = formatActivityDetails(
      JSON.stringify({
        discount_type: 'percent',
        discount_input: 15,
      }),
      true,
    );

    expect(result).toContain('15%');
  });
});
