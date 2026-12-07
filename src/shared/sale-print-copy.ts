export const SALE_RECEIPT_COPY_MARKER = '<!-- ERP_SALE_RECEIPT_COPY_NUMBER -->';

export function stampSaleReceiptCopyNumber(
  html: string,
  previousPrintCount: number,
): string {
  if (!html.includes(SALE_RECEIPT_COPY_MARKER)) {
    return html;
  }

  if (!Number.isSafeInteger(previousPrintCount) || previousPrintCount < 0) {
    throw new Error('Invalid sale print count.');
  }

  const copyNumber = previousPrintCount + 1;

  const label =
    copyNumber > 1
      ? '<div class="receipt-copy-number">' +
        'نسخة: ' +
        String(copyNumber) +
        '</div>'
      : '';

  return html.split(SALE_RECEIPT_COPY_MARKER).join(label);
}
