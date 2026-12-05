export const RECEIPT_KINDS = ['sale', 'return', 'exchange', 'shift'] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];
export const MAX_RECEIPT_COPIES = 20;

export type ReceiptTarget = { kind: ReceiptKind; id: number };
export type ReceiptPrintOptions = {
  nextCopy: number;
  printers: Array<{ name: string; displayName: string; isDefault: boolean }>;
};
export type ReceiptPrintRequest = ReceiptTarget & {
  html: string;
  copies: number;
  printerName?: string;
  interactive: boolean;
  source?: 'sale' | 'history';
};
export type ReceiptPrintResult = {
  ok: boolean;
  canceled?: boolean;
  printed: number;
  requested: number;
  message?: string;
};

export const RECEIPT_KIND_LABELS: Record<ReceiptKind, string> = {
  sale: 'فاتورة البيع',
  return: 'إيصال المرتجع',
  exchange: 'إيصال الاستبدال',
  shift: 'إيصال إغلاق الشفت',
};

export function stampTrackedReceipt(html: string, copy: number): string {
  if (!Number.isSafeInteger(copy) || copy < 1) {
    throw new Error('Invalid receipt copy number');
  }
  const marker = '<!-- ERP_SALE_RECEIPT_COPY_NUMBER -->';
  const header = '<div class="store-main-row">';
  const anchor = html.includes(marker) ? marker : header;
  if (html.split(anchor).length !== 2) {
    throw new Error('Invalid receipt header');
  }
  const label =
    copy === 1
      ? ''
      : '<div class="receipt-copy-number" style="display:block;text-align:center;direction:rtl;font-size:1rem;font-weight:900;line-height:1.3;margin:0 0 4px">نسخة: ' +
        String(copy) +
        '</div>';
  return html.replace(anchor, () => label + (anchor === header ? header : ''));
}
