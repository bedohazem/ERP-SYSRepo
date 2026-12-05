import { describe, expect, it } from 'vitest';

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
