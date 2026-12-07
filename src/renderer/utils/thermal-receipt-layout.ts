import type { ReceiptPrintSettings } from './receiptPrint';

export function thermalReceiptLayoutCss(
  settings: Pick<ReceiptPrintSettings, 'receipt_paper_size'>,
): string {
  const safeWidth =
    settings.receipt_paper_size === '80mm'
      ? '72mm'
      : settings.receipt_paper_size === '58mm'
        ? '48mm'
        : '100%';

  return `
    /* THERMAL_PHYSICAL_LAYOUT_V2 */

    @media print {
      html {
        direction: ltr;
        width: 100%;
        max-width: 100%;
        min-width: 0;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }

      body {
        direction: ltr;
        width: 100%;
        max-width: min(100%, ${safeWidth});
        min-width: 0;
        margin: 0 auto 0 0;
        box-sizing: border-box;
      }

      .receipt {
        direction: rtl;
        box-sizing: border-box;
        min-width: 0;
        max-width: 100%;
        margin-left: auto;
        margin-right: auto;
        overflow-wrap: anywhere;
      }

      .receipt table {
        max-width: 100%;
      }

      .receipt img {
        max-width: 100%;
      }
    }
  `;
}
