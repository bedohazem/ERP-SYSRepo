import { describe, expect, it } from 'vitest';

import {
  SALE_RECEIPT_COPY_MARKER,
  stampSaleReceiptCopyNumber,
} from '../../src/shared/sale-print-copy';
import { getStoredShiftCloseReceiptData } from '../../src/renderer/utils/shiftReceiptPrint';
import { buildSaleExchangeReceiptHtml } from '../../src/renderer/utils/exchangeReceiptPrint';

import {
  buildSaleReceiptHtml,
  DEFAULT_RECEIPT_PRINT_SETTINGS,
  formatReceiptClock12,
  formatReceiptDate,
} from '../../src/renderer/utils/receiptPrint';

describe('receipt clock formatting', () => {
  it('converts afternoon times to PM', () => {
    expect(formatReceiptClock12('26/10/2020 16:46')).toBe(
      '26/10/2020 04:46 PM',
    );
  });

  it('converts morning times to AM', () => {
    expect(formatReceiptClock12('26/10/2020 08:05')).toBe(
      '26/10/2020 08:05 AM',
    );
  });

  it('handles midnight and noon', () => {
    expect(formatReceiptClock12('00:30')).toBe('12:30 AM');
    expect(formatReceiptClock12('12:30')).toBe('12:30 PM');
  });

  it('does not duplicate an existing AM or PM suffix', () => {
    expect(formatReceiptClock12('04:46 PM')).toBe('04:46 PM');
    expect(formatReceiptClock12('08:05 AM')).toBe('08:05 AM');
  });

  it('keeps missing dates unchanged', () => {
    expect(formatReceiptClock12('')).toBe('');
  });

  it('includes a 12-hour time in formatted receipt dates', () => {
    expect(formatReceiptDate('2026-10-26T16:46:00Z')).toMatch(
      /(?:0[1-9]|1[0-2]):[0-5][0-9] (AM|PM)/,
    );
  });
});

describe('compact receipt seller and fonts', () => {
  function buildReceipt(salespersonUserId: number, fontSize = 12) {
    return buildSaleReceiptHtml(
      {
        sale: {
          id: 1,
          user_id: 7,
          cashier_name: 'Cashier Example',
          salesperson_user_id: salespersonUserId,
          salesperson_name: 'Seller Example',
          grand_total: 100,
          sub_total: 100,
          paid: 100,
          payment_method: 'cash',
        },
        items: [],
      },
      [],
      {},
      '',
      {
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_font_size_px: fontSize,
      },
    );
  }

  it('shows one identity when the cashier is the seller', () => {
    const html = buildReceipt(7);

    expect(html).toContain('البائع/الكاشير');
    expect(html).not.toContain('<span>البائع</span>');
    expect(html).not.toContain('<span>الكاشير</span>');
  });

  it('shows separate identities for different users', () => {
    const html = buildReceipt(8);

    expect(html).toContain('<span>البائع</span>');
    expect(html).toContain('<span>الكاشير</span>');
    expect(html).toContain('Cashier Example');
    expect(html).toContain('Seller Example');
    expect(html).not.toContain('البائع/الكاشير');
  });

  it('scales receipt typography from the configured font size', () => {
    for (const size of [9, 12, 16]) {
      const html = buildReceipt(7, size);

      expect(html).toContain('html { font-size: ' + size + 'px; }');

      expect(html).toMatch(/font-size:\s*[\d.]+rem;/);

      expect(html.match(/font-size:\s*[\d.]+px;/g) || []).toHaveLength(2);
    }
  });
});

describe('receipt info rendering regression', () => {
  function renderInfo(sellerId?: number) {
    const html = buildSaleReceiptHtml({
      sale: {
        id: 2008,
        user_id: 7,
        cashier_name: 'Same User',
        salesperson_name: sellerId === 8 ? 'Different Seller' : 'Same User',
        salesperson_user_id: sellerId,
        customer_name: 'Customer',
        payment_method: 'bank_transfer',
        grand_total: 230,
        sub_total: 230,
        paid: 230,
      },
      items: [],
    });

    const start = html.indexOf('<div class="sale-info sale-info-');

    const end = html.indexOf('<table class="items-table">', start);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    return html.slice(start, end);
  }

  it('renders exactly three fields for the same seller and cashier', () => {
    for (const sellerId of [7, undefined]) {
      const info = renderInfo(sellerId);

      expect(info.match(/class="sale-info-item"/g)).toHaveLength(3);

      expect(info.match(/Same User/g)).toHaveLength(1);

      expect(info).toContain('البائع/الكاشير');
      expect(info).not.toContain('bank_transfer');

      expect(info.match(/<div\b/g)?.length).toBe(
        info.match(/<\/div>/g)?.length,
      );
    }
  });

  it('renders exactly four fields for different sellers', () => {
    const info = renderInfo(8);

    expect(info).toContain('class="sale-info sale-info-four"');

    expect(info.match(/class="sale-info-item"/g)).toHaveLength(4);

    expect(info).not.toContain('البائع/الكاشير');
    expect(info).not.toContain('bank_transfer');

    expect(info.match(/<div\b/g)?.length).toBe(info.match(/<\/div>/g)?.length);
  });
});

describe('receipt financial details', () => {
  const baseSale = {
    id: 125,
    grand_total: 430,
    sub_total: 480,
    list_sub_total: 500,
    product_discount_value: 20,
    exchange_discount_value: 50,
    exchange_count: 1,
    remaining_amount: 0,
    current_net_total: 430,
    current_paid_amount: 430,
    payment_method: 'cash',
  };

  it('shows the actual exchange discount', () => {
    const html = buildSaleReceiptHtml({
      sale: baseSale,
      items: [],
    });

    expect(html).toContain('خصم الاستبدال');
    expect(html).toContain('-50');
    expect(html).toContain('430');
    expect(html).toContain('الدفع الأصلي');
  });

  it('uses saved return totals without subtracting them twice', () => {
    const html = buildSaleReceiptHtml(
      {
        sale: {
          ...baseSale,
          total_return_amount: 100,
          current_net_total: 330,
          current_paid_amount: 280,
          remaining_amount: 50,
        },
        items: [],
      },
      [{ refund_amount: 100 }],
    );

    expect(html).toContain('الصافي النهائي');
    expect(html).toContain('330');
    expect(html).toContain('280');
    expect(html).toContain('المديونية');
  });

  it('clearly marks cancelled receipts', () => {
    const html = buildSaleReceiptHtml({
      sale: {
        ...baseSale,
        cancelled_at: '2026-12-05 10:00:00',
        cancel_reason: 'Test cancellation',
        payment_status: 'cancelled',
      },
      items: [],
    });

    expect(html).toContain('فاتورة ملغاة');
    expect(html).toContain('بيانات الفاتورة التاريخية');
    expect(html).toContain('Test cancellation');
  });

  it('does not mark active receipts as cancelled', () => {
    const html = buildSaleReceiptHtml({
      sale: baseSale,
      items: [],
    });

    expect(html).not.toContain('فاتورة ملغاة');
  });
});

describe('stored shift receipt data', () => {
  const closedShift = {
    id: 7,
    status: 'closed',
    opened_by_name: 'Cashier',
    opened_at: '2026-12-05 09:00:00',
    closed_at: '2026-12-05 17:00:00',
    closing_counted_amount: 500,
    left_for_next_shift: 100,
    safe_transfer_amount: 400,
    expected_closing_amount: 490,
    closing_difference: 10,
  };

  it('uses persisted values without reconciliation secrets', () => {
    const receipt = getStoredShiftCloseReceiptData(closedShift);

    expect(receipt).toEqual({
      shift_id: 7,
      cashier_name: 'Cashier',
      opened_at: closedShift.opened_at,
      closed_at: closedShift.closed_at,
      closing_counted_amount: 500,
      left_for_next_shift: 100,
      safe_transfer_amount: 400,
    });
  });

  it('rejects emergency closures without physical counts', () => {
    expect(
      getStoredShiftCloseReceiptData({
        ...closedShift,
        closing_counted_amount: null,
      }),
    ).toBeNull();
  });

  it('rejects open shifts', () => {
    expect(
      getStoredShiftCloseReceiptData({
        ...closedShift,
        status: 'open',
      }),
    ).toBeNull();
  });

  it('accepts a genuinely empty closed cash drawer', () => {
    expect(
      getStoredShiftCloseReceiptData({
        ...closedShift,
        closing_counted_amount: 0,
        left_for_next_shift: 0,
        safe_transfer_amount: 0,
      }),
    ).not.toBeNull();
  });
});

describe('exchange receipt print settings', () => {
  it('uses configured width and print margins', () => {
    const html = buildSaleExchangeReceiptHtml(
      {
        id: 1,
        items: [],
      },
      {},
      '',
      {
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_width_px: 180,
        receipt_padding_top_px: 7,
        receipt_padding_right_px: 4,
        receipt_padding_bottom_px: 8,
        receipt_padding_left_px: 9,
      },
    );

    expect(html).toContain('width: 180px');
    expect(html).toContain('max-width: 100%');
    expect(html).toContain('@media print');
    expect(html).not.toContain('width: 280px');
  });
});

describe('receipt settlement and original change', () => {
  const baseSale = {
    id: 301,
    grand_total: 500,
    sub_total: 500,
    remaining_amount: 0,
    current_net_total: 500,
    current_paid_amount: 500,
    change_amount: 100,
    payment_method: 'cash',
  };

  function getPaidSection(html: string): string {
    const start = html.indexOf('<div class="summary-row paid">');

    expect(start).toBeGreaterThan(-1);

    const end = html.indexOf('</div>', start);

    expect(end).toBeGreaterThan(start);

    return html.slice(start, end);
  }

  it('preserves original payment and change on ordinary sales', () => {
    const html = buildSaleReceiptHtml({
      sale: baseSale,
      items: [],
    });

    const paid = getPaidSection(html);

    expect(paid).toContain('المدفوع');
    expect(paid).toMatch(/<strong>\s*600\s*ج\.م/);
    expect(html).toContain('الباقي للعميل');
    expect(html).not.toContain('الباقي عند البيع');
  });

  it('excludes original change from current settlement after returns', () => {
    const html = buildSaleReceiptHtml(
      {
        sale: {
          ...baseSale,
          total_return_amount: 200,
          current_net_total: 300,
          current_paid_amount: 300,
        },
        items: [],
      },
      [{ refund_amount: 200 }],
    );

    const paid = getPaidSection(html);

    expect(paid).toContain('صافي المسدد');
    expect(paid).toMatch(/<strong>\s*300\s*ج\.م/);
    expect(paid).not.toContain('400');
    expect(html).toContain('الباقي عند البيع');
  });

  it('excludes original change after exchanges', () => {
    const html = buildSaleReceiptHtml({
      sale: {
        ...baseSale,
        grand_total: 550,
        current_net_total: 550,
        current_paid_amount: 550,
        exchange_count: 1,
      },
      items: [],
    });

    const paid = getPaidSection(html);

    expect(paid).toContain('صافي المسدد');
    expect(paid).toMatch(/<strong>\s*550\s*ج\.م/);
    expect(paid).not.toContain('650');
    expect(html).toContain('الباقي عند البيع');
  });

  it('shows current settlement separately from remaining debt', () => {
    const html = buildSaleReceiptHtml({
      sale: {
        ...baseSale,
        total_return_amount: 200,
        current_net_total: 300,
        current_paid_amount: 220,
        remaining_amount: 80,
        change_amount: 0,
      },
      items: [],
    });

    const paid = getPaidSection(html);

    expect(paid).toContain('صافي المسدد');
    expect(paid).toMatch(/<strong>\s*220\s*ج\.م/);
    expect(html).toContain('المديونية');
    expect(html).not.toContain('الباقي عند البيع');
  });
});

describe('sale receipt copy numbering', () => {
  function buildReceipt() {
    return buildSaleReceiptHtml(
      {
        sale: {
          id: 2008,
          grand_total: 250,
          remaining_amount: 0,
          payment_method: 'cash',
        },
        items: [],
      },
      [],
      {
        app_name: 'Preview Store',
      },
    );
  }

  it('keeps the original receipt without a copy number', () => {
    const html = stampSaleReceiptCopyNumber(buildReceipt(), 0);

    expect(html).not.toContain('نسخة:');
    expect(html).not.toContain(SALE_RECEIPT_COPY_MARKER);
    expect(html).toContain('Preview Store');
  });

  it('shows copy numbers starting from the second print', () => {
    for (const count of [1, 2, 3, 9, 99]) {
      const html = stampSaleReceiptCopyNumber(buildReceipt(), count);

      expect(html).toContain('نسخة: ' + String(count + 1));

      expect(html).not.toContain(SALE_RECEIPT_COPY_MARKER);
    }
  });

  it('places the copy number above the store header', () => {
    const html = stampSaleReceiptCopyNumber(buildReceipt(), 1);

    const copyIndex = html.indexOf('<div class="receipt-copy-number">');

    const storeIndex = html.indexOf('<div class="store-main-row">');

    expect(copyIndex).toBeGreaterThan(-1);
    expect(copyIndex).toBeLessThan(storeIndex);
  });

  it('does not number unrelated print documents', () => {
    const html = '<html><body>Other receipt</body></html>';

    expect(stampSaleReceiptCopyNumber(html, 5)).toBe(html);
  });

  it('rejects invalid print counters', () => {
    for (const count of [-1, NaN, 1.5]) {
      expect(() => stampSaleReceiptCopyNumber(buildReceipt(), count)).toThrow();
    }
  });
});

describe('unified Cairo receipt execution time', () => {
  it('uses Cairo summer time and the actual next calendar day', () => {
    expect(formatReceiptDate('2026-07-31 22:00:00')).toBe(
      '01/08/2026  01:00 AM',
    );
  });

  it('uses Cairo winter time across midnight', () => {
    expect(formatReceiptDate('2026-12-15 21:59:00')).toBe(
      '15/12/2026  11:59 PM',
    );

    expect(formatReceiptDate('2026-12-15 22:00:00')).toBe(
      '16/12/2026  12:00 AM',
    );
  });

  it('does not mix an accounting date with execution time', () => {
    expect(formatReceiptDate('2026-07-31 22:00:00', '2026-07-31')).toBe(
      '01/08/2026  01:00 AM',
    );
  });

  it('treats SQLite UTC timestamps and ISO UTC timestamps equally', () => {
    const sqlite = formatReceiptDate('2026-07-31 22:00:00');

    expect(formatReceiptDate('2026-07-31T22:00:00Z')).toBe(sqlite);

    expect(formatReceiptDate('2026-08-01T01:00:00+03:00')).toBe(sqlite);
  });

  it('handles missing and invalid timestamps safely', () => {
    expect(formatReceiptDate(undefined)).toBe('—');
    expect(formatReceiptDate(null)).toBe('—');
    expect(formatReceiptDate('invalid')).toBe('—');
    expect(formatReceiptDate('2026-02-30 10:00:00')).toBe('—');
  });

  it('prints the original actual sale date instead of the accounting date', () => {
    const data = {
      sale: {
        id: 405,
        created_at: '2026-07-31 22:00:00',
        business_date: '2026-07-31',
        grand_total: 100,
        sub_total: 100,
        paid: 100,
        remaining_amount: 0,
        payment_method: 'cash',
      },
      items: [],
    };

    const original = buildSaleReceiptHtml(data);
    const reprint = buildSaleReceiptHtml(data);

    expect(original).toContain('01/08/2026  01:00 AM');

    expect(original).not.toContain('31/07/2026  01:00 AM');

    expect(reprint).toContain('01/08/2026  01:00 AM');
  });

  it('prints the actual exchange date across midnight', () => {
    const html = buildSaleExchangeReceiptHtml({
      id: 405,
      original_sale_id: 100,
      created_at: '2026-07-31 22:00:00',
      business_date: '2026-07-31',
      items: [],
    });

    expect(html).toContain('01/08/2026  01:00 AM');

    expect(html).not.toContain('31/07/2026  01:00 AM');
  });
});
