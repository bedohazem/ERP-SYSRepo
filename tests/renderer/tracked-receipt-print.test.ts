import { describe, expect, it } from 'vitest';
import { stampTrackedReceipt } from '../../src/shared/tracked-receipt-print';
import { buildReceiptTestHtml } from '../../src/renderer/utils/receipt-print-preview';
import { DEFAULT_RECEIPT_PRINT_SETTINGS } from '../../src/renderer/utils/receiptPrint';
import { buildSaleReturnReceiptHtml } from '../../src/renderer/utils/returnReceiptPrint';

describe('tracked thermal receipt templates', () => {
  it('stamps the three existing templates above the store header, only from copy two', () => {
    for (const kind of ['sale', 'exchange', 'shift'] as const) {
      const html = buildReceiptTestHtml(kind, DEFAULT_RECEIPT_PRINT_SETTINGS);
      expect(stampTrackedReceipt(html, 1)).not.toContain('نسخة:');
      const second = stampTrackedReceipt(html, 2);
      expect(second).toContain('نسخة: 2');
      expect(second.indexOf('نسخة: 2')).toBeLessThan(
        second.indexOf('<div class="store-main-row">'),
      );
      expect(stampTrackedReceipt(html, 10)).toContain('نسخة: 10');
    }
  });
  it('prints a standalone return with stored amounts and cancellation state', () => {
    const html = buildSaleReturnReceiptHtml({
      id: 7,
      original_sale_id: 9,
      refund_amount: 150,
      cash_refund_amount: 50,
      debt_reduction_amount: 100,
      cancelled_at: '2026-01-01',
      items: [
        {
          product_name: 'Long item',
          quantity: 1,
          unit_price: 150,
          line_total: 150,
        },
      ],
    });
    expect(html).toContain('مرتجع ملغي');
    expect(html).toContain('Long item');
    expect(html).toContain('150');
    expect(html).toContain('100');
    expect(stampTrackedReceipt(html, 3)).toContain('نسخة: 3');
  });
  it('rejects invalid numbering and unsupported templates', () => {
    expect(() => stampTrackedReceipt('<html></html>', 2)).toThrow();
    expect(() =>
      stampTrackedReceipt('<div class="store-main-row">', 0),
    ).toThrow();
  });
});
