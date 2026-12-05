import { describe, expect, it } from 'vitest';

import { DEFAULT_RECEIPT_PRINT_SETTINGS } from '../../src/renderer/utils/receiptPrint';

import {
  buildReceiptPreviewHtml,
  buildReceiptTestHtml,
  getReceiptPreviewPageWidth,
  isValidReceiptPreviewSettings,
  RECEIPT_PREVIEW_TYPES,
} from '../../src/renderer/utils/receipt-print-preview';

describe('live receipt print preview', () => {
  it('builds all three actual receipt templates', () => {
    for (const type of RECEIPT_PREVIEW_TYPES) {
      const html = buildReceiptTestHtml(
        type.value,
        DEFAULT_RECEIPT_PRINT_SETTINGS,
        {
          app_name: 'Preview Store',
          store_phone: '01000000000',
          store_address: 'Cairo',
        },
      );

      expect(html).toContain('Preview Store');

      expect(html).toContain('نسخة تجريبية - ليست مستندًا ماليًا');

      expect(html).toContain('<div class="receipt">');
    }
  });

  it('uses the print media rules inside the isolated preview', () => {
    for (const type of RECEIPT_PREVIEW_TYPES) {
      const settings = {
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_width_px: 180,
        receipt_font_size_px: 14,
      };

      const printHtml = buildReceiptTestHtml(type.value, settings);

      const previewHtml = buildReceiptPreviewHtml(type.value, settings);

      expect(printHtml).toContain('@media print');
      expect(previewHtml).not.toContain('@media print');
      expect(previewHtml).toContain('@media all');
      expect(previewHtml).toContain('Content-Security-Policy');
      expect(previewHtml).toContain('180px');
      expect(previewHtml).toContain('14px');
    }
  });

  it('validates the same supported ranges as receipt settings', () => {
    expect(isValidReceiptPreviewSettings(DEFAULT_RECEIPT_PRINT_SETTINGS)).toBe(
      true,
    );

    expect(
      isValidReceiptPreviewSettings({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_font_size_px: 30,
      }),
    ).toBe(false);

    expect(
      isValidReceiptPreviewSettings({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_width_px: 0,
      }),
    ).toBe(false);

    expect(
      isValidReceiptPreviewSettings({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_padding_left_px: -1,
      }),
    ).toBe(false);
  });

  it('uses the selected paper width', () => {
    expect(
      getReceiptPreviewPageWidth({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_paper_size: '80mm',
      }),
    ).toBe(302);

    expect(
      getReceiptPreviewPageWidth({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_paper_size: '58mm',
      }),
    ).toBe(219);

    expect(
      getReceiptPreviewPageWidth({
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_paper_size: 'custom',
        receipt_width_px: 200,
        receipt_padding_left_px: 10,
        receipt_padding_right_px: 5,
      }),
    ).toBe(215);
  });

  it('does not expose shift reconciliation details', () => {
    const html = buildReceiptTestHtml('shift', DEFAULT_RECEIPT_PRINT_SETTINGS);

    expect(html).toContain('5500');
    expect(html).toContain('5000');
    expect(html).not.toContain('expected_closing_amount');
    expect(html).not.toContain('closing_difference');
    expect(html).not.toContain('عجز');
    expect(html).not.toContain('زيادة');
  });
});
