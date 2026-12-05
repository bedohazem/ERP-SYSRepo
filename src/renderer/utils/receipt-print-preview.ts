import {
  buildSaleReceiptHtml,
  type ReceiptPrintSettings,
  type StoreReceiptInfo,
} from './receiptPrint';

import { buildShiftCloseReceiptHtml } from './shiftReceiptPrint';

import { buildSaleExchangeReceiptHtml } from './exchangeReceiptPrint';

export type ReceiptPreviewType = 'sale' | 'shift' | 'exchange';

export const RECEIPT_PREVIEW_TYPES = [
  { value: 'sale', label: 'فاتورة بيع' },
  { value: 'shift', label: 'إغلاق شفت' },
  { value: 'exchange', label: 'استبدال' },
] as const;

const NUMERIC_LIMITS = [
  ['receipt_width_px', 150, 320],
  ['receipt_font_size_px', 9, 16],
  ['receipt_padding_top_px', 0, 60],
  ['receipt_padding_right_px', 0, 60],
  ['receipt_padding_bottom_px', 0, 60],
  ['receipt_padding_left_px', 0, 60],
] as const;

export function isValidReceiptPreviewSettings(
  settings: ReceiptPrintSettings,
): boolean {
  return NUMERIC_LIMITS.every(([key, min, max]) => {
    const value = settings[key];

    return Number.isFinite(value) && value >= min && value <= max;
  });
}

export function updateReceiptPrintField<K extends keyof ReceiptPrintSettings>(
  settings: ReceiptPrintSettings,
  key: K,
  value: ReceiptPrintSettings[K],
): ReceiptPrintSettings {
  return {
    ...settings,
    [key]: value,
  };
}

export function getReceiptPreviewPageWidth(
  settings: ReceiptPrintSettings,
): number {
  if (settings.receipt_paper_size === '80mm') {
    return Math.round((80 * 96) / 25.4);
  }

  if (settings.receipt_paper_size === '58mm') {
    return Math.round((58 * 96) / 25.4);
  }

  return (
    settings.receipt_width_px +
    settings.receipt_padding_left_px +
    settings.receipt_padding_right_px
  );
}

const SAMPLE_DATE = '2026-12-05 14:30:00';

export function buildReceiptTestHtml(
  type: ReceiptPreviewType,
  settings: ReceiptPrintSettings,
  storeInfo: StoreReceiptInfo = {},
  qrDataUrl = '',
): string {
  if (!isValidReceiptPreviewSettings(settings)) {
    throw new Error('Invalid receipt print settings.');
  }

  let html: string;

  switch (type) {
    case 'shift':
      html = buildShiftCloseReceiptHtml(
        {
          shift_id: 125,
          cashier_name: 'كاشير تجريبي',
          opened_at: '2026-12-05 08:00:00',
          closed_at: SAMPLE_DATE,
          closing_counted_amount: 5500,
          left_for_next_shift: 500,
        },
        storeInfo,
        settings,
      );
      break;

    case 'exchange':
      html = buildSaleExchangeReceiptHtml(
        {
          id: 125,
          code: 'EXC-00125',
          original_sale_id: 120,
          created_at: SAMPLE_DATE,
          customer_name: 'عميل تجريبي',
          cashier_name: 'كاشير تجريبي',
          old_group_total: 200,
          new_group_total: 250,
          exchange_discount_value: 10,
          difference_amount: 40,
          cash_collection_amount: 40,
          cash_refund_amount: 0,
          debt_reduction_amount: 0,
          payment_method: 'store_cash',
          items: [
            {
              old_product_name: 'تيشيرت رجالي',
              old_size: 'M',
              old_color: 'أسود',
              old_unit_price: 200,
              old_list_unit_price: 200,
              new_product_name: 'تيشيرت رجالي',
              new_size: 'L',
              new_color: 'أبيض',
              new_unit_price: 250,
              new_list_unit_price: 250,
              quantity: 1,
            },
          ],
        },
        storeInfo,
        qrDataUrl,
        settings,
      );
      break;

    default:
      html = buildSaleReceiptHtml(
        {
          sale: {
            id: 125,
            user_id: 1,
            salesperson_user_id: 1,
            cashier_name: 'كاشير تجريبي',
            salesperson_name: 'كاشير تجريبي',
            customer_name: 'عميل نقدي',
            created_at: SAMPLE_DATE,
            business_date: '2026-12-05',
            sub_total: 490,
            list_sub_total: 540,
            product_discount_value: 50,
            discount_value: 20,
            grand_total: 470,
            paid_amount: 470,
            paid: 470,
            remaining_amount: 0,
            current_net_total: 470,
            current_paid_amount: 470,
            change_amount: 0,
            payment_status: 'paid',
            payment_method: 'split',
          },
          items: [
            {
              product_name: 'تيشيرت قطن رجالي',
              size: 'XL',
              color: 'أسود',
              quantity: 1,
              unit_price: 250,
              list_unit_price: 300,
              line_total: 250,
            },
            {
              product_name: 'بنطلون جينز',
              size: '34',
              color: 'أزرق',
              quantity: 2,
              unit_price: 120,
              list_unit_price: 120,
              line_total: 240,
            },
          ],
          payments: [
            {
              payment_method: 'store_cash',
              amount: 270,
            },
            {
              payment_method: 'owner_bank',
              amount: 200,
            },
          ],
        },
        [],
        storeInfo,
        qrDataUrl,
        settings,
      );
      break;
  }

  const marker = '<div class="receipt">';

  if (html.split(marker).length !== 2) {
    throw new Error('Unexpected receipt template.');
  }

  return html.replace(
    marker,
    marker +
      '<div style="border:1px dashed #222;padding:5px;margin-bottom:6px;text-align:center;font-weight:900;font-size:1rem;">' +
      'نسخة تجريبية - ليست مستندًا ماليًا' +
      '</div>',
  );
}

export function buildReceiptPreviewHtml(
  type: ReceiptPreviewType,
  settings: ReceiptPrintSettings,
  storeInfo: StoreReceiptInfo = {},
  qrDataUrl = '',
): string {
  const html = buildReceiptTestHtml(type, settings, storeInfo, qrDataUrl);

  // Apply the actual print layout inside the preview.
  // The preview is isolated in a sandboxed iframe.

  return html
    .replace(/@media\s+print\b/g, '@media all')
    .replace(
      /<head>/i,
      '<head>' +
        '<meta http-equiv="Content-Security-Policy" content="' +
        "default-src 'none'; " +
        "style-src 'unsafe-inline'; " +
        'img-src data: blob: file: https:; ' +
        "object-src 'none'; " +
        "base-uri 'none'; " +
        "form-action 'none';" +
        '">',
    );
}
