import { describe, expect, it } from 'vitest';

import { DEFAULT_RECEIPT_PRINT_SETTINGS } from '../../src/renderer/utils/receiptPrint';

import {
  buildReceiptPreviewHtml,
  buildReceiptTestHtml,
  getReceiptPreviewPageWidth,
  updateReceiptPrintField,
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

describe('receipt physical paper size', () => {
  it('preserves 80mm paper when changing typography or margins', () => {
    let settings = updateReceiptPrintField(
      DEFAULT_RECEIPT_PRINT_SETTINGS,
      'receipt_font_size_px',
      14,
    );

    settings = updateReceiptPrintField(settings, 'receipt_padding_left_px', 40);

    settings = updateReceiptPrintField(settings, 'receipt_width_px', 280);

    expect(settings.receipt_paper_size).toBe('80mm');
    expect(settings.receipt_font_size_px).toBe(14);

    const requestedWidth =
      settings.receipt_width_px +
      settings.receipt_padding_left_px +
      settings.receipt_padding_right_px;

    expect(getReceiptPreviewPageWidth(settings)).toBe(302);

    expect(requestedWidth).toBeGreaterThan(
      getReceiptPreviewPageWidth(settings),
    );
  });

  it('preserves 58mm paper when customizing the layout', () => {
    const settings = updateReceiptPrintField(
      {
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_paper_size: '58mm',
      },
      'receipt_width_px',
      190,
    );

    expect(settings.receipt_paper_size).toBe('58mm');
    expect(getReceiptPreviewPageWidth(settings)).toBe(219);
  });

  it('allows explicitly selecting custom paper', () => {
    const settings = updateReceiptPrintField(
      DEFAULT_RECEIPT_PRINT_SETTINGS,
      'receipt_paper_size',
      'custom',
    );

    expect(settings.receipt_paper_size).toBe('custom');
  });
});

describe('unified centered store header', () => {
  it('keeps sales receipt header centered override', () => {
    const file = require('fs').readFileSync(
      'src/renderer/utils/receiptPrint.ts',
      'utf8',
    );

    expect(file).toContain('UNIFIED_CENTERED_STORE_HEADER_V1');
    expect(file).toContain('.store-main-row');
    expect(file).toContain('justify-content: center;');
    expect(file).toContain('.store-name');
    expect(file).toContain('text-align: center;');
  });

  it('keeps exchange receipt header centered override', () => {
    const file = require('fs').readFileSync(
      'src/renderer/utils/exchangeReceiptPrint.ts',
      'utf8',
    );

    expect(file).toContain('UNIFIED_CENTERED_STORE_HEADER_V1');
    expect(file).toContain('.store .logo');
    expect(file).toContain('margin: 0;');
  });
});

describe('consistent thermal receipt alignment', () => {
  it('groups the exchange logo and store name in one row', () => {
    const html = buildReceiptTestHtml(
      'exchange',
      DEFAULT_RECEIPT_PRINT_SETTINGS,
      {
        app_name: 'Preview Store',
        app_logo_url: 'https://example.com/logo.png',
        store_phone: '01000000000',
        store_address: 'Cairo',
      },
    );

    const start = html.indexOf('<div class="store-main-row">');
    const end = html.indexOf('<div class="contact">', start);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const header = html.slice(start, end);

    expect(header).toContain('class="logo"');
    expect(header).toContain('class="store-name"');
    expect(header).toContain('Preview Store');

    expect(html).toContain('class="phone"');
    expect(html).toContain('class="address"');
  });

  it('separates physical page direction from RTL receipt content', () => {
    for (const type of RECEIPT_PREVIEW_TYPES) {
      const html = buildReceiptTestHtml(
        type.value,
        DEFAULT_RECEIPT_PRINT_SETTINGS,
      );

      expect(html).toContain('THERMAL_PHYSICAL_LAYOUT_V2');
      expect(html).toContain('max-width: min(100%, 72mm)');
      expect(html).toContain('margin: 0 auto 0 0');
      expect(html).not.toContain('@page');

      const layout = html.split('THERMAL_PHYSICAL_LAYOUT_V2')[1];

      expect(layout).toMatch(/html\s*\{\s*direction:\s*ltr/);
      expect(layout).toMatch(/body\s*\{\s*direction:\s*ltr/);
      expect(layout).toMatch(/\.receipt\s*\{\s*direction:\s*rtl/);
    }
  });

  it('limits the physical width of 58mm receipts', () => {
    for (const type of RECEIPT_PREVIEW_TYPES) {
      const html = buildReceiptTestHtml(type.value, {
        ...DEFAULT_RECEIPT_PRINT_SETTINGS,
        receipt_paper_size: '58mm',
      });

      expect(html).toContain('max-width: min(100%, 48mm)');
    }
  });
});
