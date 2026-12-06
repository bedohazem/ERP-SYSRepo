import { thermalReceiptLayoutCss } from './thermal-receipt-layout';
import QRCode from 'qrcode';
import {
  printTrackedReceipt,
  trackedReceiptPaperWidth,
} from './tracked-receipt-dialog';
import { SALE_RECEIPT_COPY_MARKER } from '../../shared/sale-print-copy';
import {
  getPaymentMethodLabel,
  getPaymentMethodShortLabel,
} from './payment-method';
import { roundFinancial } from '../../shared/money';

export type SaleReceiptData = {
  sale: any;
  items: any[];

  payments?: Array<{
    payment_method: string;
    amount: number;
  }>;

  loyalty?: any[];
};

export type StoreReceiptInfo = {
  app_name?: string;
  app_logo_url?: string;
  store_phone?: string;
  store_address?: string;
  store_qr_enabled?: boolean;
  store_qr_title?: string;
  store_qr_primary_url?: string;
};

export type ReceiptPrintSettings = {
  receipt_silent_print: boolean;
  receipt_paper_size: '80mm' | '58mm' | 'custom';
  receipt_width_px: number;
  receipt_padding_top_px: number;
  receipt_padding_right_px: number;
  receipt_padding_bottom_px: number;
  receipt_padding_left_px: number;
  receipt_font_size_px: number;
};

export const DEFAULT_RECEIPT_PRINT_SETTINGS: ReceiptPrintSettings = {
  receipt_silent_print: false,
  receipt_paper_size: '80mm',
  receipt_width_px: 245,
  receipt_padding_top_px: 10,
  receipt_padding_right_px: 11,
  receipt_padding_bottom_px: 10,
  receipt_padding_left_px: 11,
  receipt_font_size_px: 12,
};

export const ENGINEER_FOOTER =
  'برمجة وتصميم: م/عبدالرحمن حازم   01155559287-01068377869';

export function money(value: number | string | null | undefined): string {
  return String(roundFinancial(value));
}

export function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function getPaymentStatusLabel(status?: string | null) {
  if (status === 'paid') return 'مدفوعة';
  if (status === 'partial') return 'مدفوعة جزئيًا';
  if (status === 'unpaid') return 'غير مدفوعة';
  if (status === 'cancelled') return 'ملغاة';
  return status || '—';
}

function formatReceiptDateOriginal(
  value?: string | null,
  businessDate?: string | null,
): string {
  if (!value) return '—';

  try {
    const raw = String(value);
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z';
    const date = new Date(normalized);

    let datePart = date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    if (businessDate && /^\d{4}-\d{2}-\d{2}$/.test(String(businessDate))) {
      const [year, month, day] = String(businessDate).split('-');
      datePart = `${day}/${month}/${year}`;
    }

    const timePart = date.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

    return `${datePart}  ${timePart}`;
  } catch {
    return value;
  }
}

function normalizeReceiptName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

function renderSaleInfoItems(
  sale: Record<string, unknown>,
  paymentText: string,
): string {
  const customerName = normalizeReceiptName(sale.customer_name) || 'عميل نقدي';

  const sellerName = normalizeReceiptName(sale.salesperson_name);

  const cashierName = normalizeReceiptName(sale.cashier_name);

  const cashierUserId = Number(sale.user_id ?? 0);
  const sellerUserId = Number(sale.salesperson_user_id ?? 0);

  const hasBothIds = cashierUserId > 0 && sellerUserId > 0;

  const samePerson = hasBothIds
    ? cashierUserId === sellerUserId
    : Boolean(sellerName && cashierName && sellerName === cashierName);

  const items = [
    {
      label: 'العميل',
      value: customerName,
    },
  ];

  if (samePerson && sellerName) {
    items.push({
      label: 'البائع/الكاشير',
      value: sellerName,
    });
  } else {
    if (sellerName) {
      items.push({
        label: 'البائع',
        value: sellerName,
      });
    }

    items.push({
      label: 'الكاشير',
      value: cashierName || '—',
    });
  }

  items.push({
    label:
      Number(sale.exchange_count || 0) > 0 ||
      Number(sale.total_return_amount || 0) > 0
        ? 'الدفع الأصلي'
        : 'طريقة الدفع',
    value: paymentText || '—',
  });

  const layoutClass =
    items.length === 4 ? 'sale-info-four' : 'sale-info-default';

  return `
    <div class="sale-info ${layoutClass}">
      ${items
        .map(
          (item) => `
            <div class="sale-info-item">
              <span>${escapeHtml(item.label)}</span>
              <strong>${escapeHtml(item.value)}</strong>
            </div>
          `,
        )
        .join('')}
    </div>
  `;
}

export function formatReceiptClock12(value: string): string {
  return value.replace(
    /(^|[^0-9])([01]?\d|2[0-4]):([0-5]\d)(?::[0-5]\d)?(?:\s*(AM|PM))?(?!\d)/i,
    (_, prefix, hours, minutes, existingPeriod) => {
      const hour = Number(hours);
      const period = existingPeriod
        ? existingPeriod.toUpperCase()
        : hour % 24 >= 12
          ? 'PM'
          : 'AM';

      const displayHour = String(hour % 12 || 12).padStart(2, '0');

      return prefix + displayHour + ':' + minutes + ' ' + period;
    },
  );
}

export function formatReceiptDate(
  value?: string | null,
  businessDate?: string | null,
): string {
  return formatReceiptClock12(formatReceiptDateOriginal(value, businessDate));
}

export async function loadReceiptStoreInfo(): Promise<StoreReceiptInfo> {
  try {
    const status = await window.api.getLicenseStatus();

    return {
      app_name: status.app_name,
      app_logo_url: status.app_logo_url,
      store_phone: status.store_phone,
      store_address: status.store_address,
      store_qr_enabled: status.store_qr_enabled,
      store_qr_title: status.store_qr_title,
      store_qr_primary_url: status.store_qr_primary_url,
    };
  } catch (error) {
    console.error('Failed to load store receipt info:', error);
    return {};
  }
}

export async function loadReceiptPrintSettings(): Promise<ReceiptPrintSettings> {
  try {
    return await window.api.getReceiptPrintSettings();
  } catch (error) {
    console.error('Failed to load receipt print settings:', error);
    return DEFAULT_RECEIPT_PRINT_SETTINGS;
  }
}

export async function buildReceiptQrDataUrl(
  storeInfo: StoreReceiptInfo,
): Promise<string> {
  try {
    if (storeInfo.store_qr_enabled && storeInfo.store_qr_primary_url?.trim()) {
      return await QRCode.toDataURL(storeInfo.store_qr_primary_url.trim(), {
        width: 120,
        margin: 1,
        errorCorrectionLevel: 'M',
      });
    }
  } catch (error) {
    console.error('Failed to generate receipt QR:', error);
  }

  return '';
}

export async function openReceiptPrintWindow(
  html: string,
  saleId?: number,
  onLogError?: (message: string) => void,
  printSource?: 'sale' | 'history',
): Promise<boolean> {
  try {
    const result = await window.api.printHtmlWithDialog({
      html,
      sale_id: saleId,
      print_source: printSource,
      previewHeight: 700,
      previewWidth: 420,
    });

    if (result?.log_failed) {
      onLogError?.(result.message || 'تعذر تسجيل عملية الطباعة في السجل');
    }

    /*
     * الإلغاء اختيار طبيعي من المستخدم،
     * وليس خطأ في الطباعة.
     */
    if (result?.canceled) {
      return true;
    }

    return Boolean(result?.ok);
  } catch (error) {
    console.error('Print dialog failed:', error);

    return false;
  }
}

function getReceiptFinance(
  receipt: SaleReceiptData,
  returnHistory: any[] = [],
) {
  const remainingAmount = Math.max(
    0,
    Number(receipt.sale.remaining_amount || 0),
  );

  const grandTotal = Number(receipt.sale.grand_total || 0);

  const paidNetAmount = Math.max(0, grandTotal - remainingAmount);
  const activeReturnHistory = returnHistory.filter(
    (item: any) => !item?.cancelled_at,
  );
  const calculatedReturns = activeReturnHistory.reduce((sum, item: any) => {
    return sum + Number(item.refund_amount ?? item.total_return_amount ?? 0);
  }, 0);

  const totalReturns = Math.max(
    0,
    roundFinancial(receipt.sale.total_return_amount ?? calculatedReturns),
  );

  const netTotal = Math.max(
    0,
    roundFinancial(receipt.sale.current_net_total ?? grandTotal - totalReturns),
  );

  const netPaidAmount = Math.max(
    0,
    roundFinancial(
      receipt.sale.current_paid_amount ?? netTotal - remainingAmount,
    ),
  );

  const changeAmount = Math.max(0, Number(receipt.sale.change_amount || 0));

  const receivedAmount = netPaidAmount + changeAmount;

  return {
    remainingAmount,
    grandTotal,
    paidNetAmount,
    totalReturns,
    netPaidAmount,
    netTotal,
    changeAmount,
    receivedAmount,
  };
}

export function buildSaleReceiptHtml(
  receipt: SaleReceiptData,
  returnHistory: any[] = [],
  storeInfo: StoreReceiptInfo = {},
  qrDataUrl = '',
  printSettings: ReceiptPrintSettings = DEFAULT_RECEIPT_PRINT_SETTINGS,
) {
  const sale = receipt.sale;

  const isCancelled =
    Boolean(sale.cancelled_at) || sale.payment_status === 'cancelled';
  const validPayments = (receipt.payments ?? []).filter(
    (payment) =>
      payment.payment_method !== 'split' && Number(payment.amount || 0) > 0,
  );

  const paymentText =
    validPayments.length > 1
      ? validPayments
          .map(
            (payment) =>
              `${getPaymentMethodShortLabel(
                payment.payment_method,
              )} ${money(payment.amount)}`,
          )
          .join(' + ')
      : validPayments.length === 1
        ? getPaymentMethodShortLabel(validPayments[0].payment_method)
        : getPaymentMethodShortLabel(sale.payment_method) || '—';
  const finance = getReceiptFinance(receipt, returnHistory);

  const hasReceiptAdjustments =
    Number(sale.exchange_count || 0) > 0 || finance.totalReturns > 0;

  const {
    remainingAmount,
    grandTotal,
    paidNetAmount,
    totalReturns,
    netPaidAmount,
    netTotal,
    changeAmount,
    receivedAmount,
  } = finance;

  const storeName = String(storeInfo.app_name || 'ERP Store').trim();

  const storeLogoUrl = String(storeInfo.app_logo_url || '').trim();

  const storePhone = String(storeInfo.store_phone || '').trim();

  const storeAddress = String(storeInfo.store_address || '').trim();

  const itemRows = receipt.items
    .map((item: any) => {
      const originalQty = Number(item.quantity || 0);
      const returnedQty = Number(item.returned_quantity || 0);
      const netQty = Math.max(0, originalQty - returnedQty);
      const unitPrice = Number(item.unit_price || 0);
      const listUnitPrice = Math.max(
        unitPrice,

        Number(item.list_unit_price ?? item.unit_price ?? 0),
      );
      const netLineTotal = netQty * unitPrice;

      const details = [
        item.size ? String(item.size) : '',
        item.color ? String(item.color) : '',
      ]
        .filter(Boolean)
        .join(' / ');

      return `
      <tr class="${returnedQty > 0 ? 'has-return' : ''}">
        <td class="product-cell">
          <strong>${escapeHtml(item.product_name)}</strong>

          ${
            details
              ? `<div class="product-details">${escapeHtml(details)}</div>`
              : ''
          }

          ${
            returnedQty > 0
              ? `<div class="return-note">مرتجع ${returnedQty} من ${originalQty}</div>`
              : ''
          }
        </td>

        <td>${netQty}</td>
                <td>
          ${
            listUnitPrice > unitPrice
              ? `
                <div
                  style="
                    font-size: 0.8333rem;
                    color:#666;
                    white-space:nowrap;
                  "
                >
                  <span>قبل </span>
                  <span style="text-decoration:line-through;font-weight:700;">
                    ${money(listUnitPrice)}
                  </span>
                </div>

                <div
                  style="
                    font-size: 1rem;
                    font-weight:900;
                    white-space:nowrap;
                  "
                >
                  ${money(unitPrice)}
                </div>
              `
              : money(unitPrice)
          }
        </td>
        <td class="line-total">${money(netLineTotal)}</td>
      </tr>
    `;
    })
    .join('');

  return `
    <!doctype html>

    <html lang="ar" dir="rtl">

      <head>

        <meta charset="UTF-8" />

        <title>
          فاتورة #${escapeHtml(sale.id)}
        </title>

        <style>
html { font-size: ${printSettings.receipt_font_size_px}px; }

          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            padding: 10px;
            background: #fff;
            color: #111;
            font-family: Arial, Tahoma, sans-serif;
            font-size: ${printSettings.receipt_font_size_px}px;
          }

          .receipt {
            width: 280px;
            margin: 0 auto;
          }

          .header {
            padding: 5px 0 7px;
            border-bottom: 1px solid #222;
          }

          /* اللوجو + اسم المحل */
          .store-main-row {
            display: flex;
            align-items: center;
            justify-content: flex-start;
            gap: 10px;
            direction: ltr;
          }

          .logo {
            width: 48px;
            height: 48px;
            object-fit: cover;
            border-radius: 50%;
            flex-shrink: 0;
            display: block;
          }

          .store-name {
            font-size: 1.5833rem;
            line-height: 1;
            font-weight: 900;
            color: #111;
            white-space: nowrap;
          }

          /* التليفون + العنوان */
          .store-contact-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-top: 5px;
            direction: ltr;
            font-size: 0.7917rem;
            color: #222;
          }

          .store-contact-item {
            display: flex;
            align-items: center;
            gap: 4px;
            white-space: nowrap;
            font-weight: 700;
          }

          .store-contact-item.phone {
            direction: ltr;
          }

          .store-contact-item.address {
            direction: rtl;
          }

          .contact-svg {
            width: 13px;
            height: 13px;
            flex-shrink: 0;
            fill: #111;
          }

          /* رقم الفاتورة + العنوان + التاريخ */
          .invoice-title-row {
            display: grid;
            grid-template-columns: 58px 1fr 125px;
            align-items: center;
            gap: 7px;
            padding: 7px 0;
            direction: ltr;
            border-bottom: 1px dashed #999;
          }

          .invoice-number {
            justify-self: start;
            min-width: 42px;
            padding: 5px 7px;
            border: 1.2px solid #222;
            border-radius: 7px;
            text-align: center;
            direction: ltr;
            font-size: 0.8333rem;
            font-weight: 700;
            line-height: 1;
          }

          .invoice-title {
            justify-self: end;
            direction: rtl;
            text-align: right;
            white-space: nowrap;
            font-size: 1.4167rem;
            font-weight: 900;
            line-height: 1;
          }

          .invoice-date {
            justify-self: end;
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 4px;
            direction: ltr;
            white-space: nowrap;
            color: #222;
            font-size: 0.8333rem;
            font-weight: 700;
          }

          .date-svg {
            width: 15px;
            height: 15px;
            flex-shrink: 0;
            fill: none;
            stroke: #111;
            stroke-width: 1.8;
          }


          .sale-info {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            align-items: stretch;
            width: 100%;
            padding: 7px 0;
            direction: rtl;
            border-bottom: 1px dashed #999;
          }

          .sale-info-default {
            grid-template-columns: repeat(3, minmax(0, 1fr));
          }

          .sale-info-four {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            position: relative;
          }

          .sale-info-four::after {
            content: '';
            position: absolute;
            left: 0;
            right: 0;
            top: 50%;
            border-top: 1px dashed #999;
            transform: translateY(-0.5px);
            pointer-events: none;
          }

          .sale-info-four > .sale-info-item:nth-child(1),
          .sale-info-four > .sale-info-item:nth-child(2) {
            padding-bottom: 8px;
          }

          .sale-info-four > .sale-info-item:nth-child(3),
          .sale-info-four > .sale-info-item:nth-child(4) {
            padding-top: 8px;
          }

          .sale-info-item {
            min-width: 0;
          }

          .sale-info-item span,
          .sale-info-item strong {
            overflow-wrap: anywhere;
          }

          .sale-info-item {
            text-align: center;
            padding: 2px 6px;
            min-width: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
          }

          .sale-info-item:not(:last-child) {
            border-left: 1px dashed #aaa;
          }

          .sale-info-item span {
            display: block;
            font-size: 0.75rem;
            color: #555;
            margin-bottom: 4px;
            line-height: 1;
          }

          .sale-info-item strong {
            display: block;
            font-size: 0.9167rem;
            font-weight: 900;
            color: #111;
            line-height: 1.2;
            overflow-wrap: anywhere;
          }

          .items-table {
            width: 100%;
            border-collapse: collapse;
            margin: 8px 0 10px;
            table-layout: fixed;
            font-size: 0.875rem;
          }

          .items-table th {
            padding: 5px 3px;
            border-top: 1px solid #555;
            border-bottom: 1px solid #555;
            font-size: 0.7917rem;
            font-weight: 900;
            text-align: center;
          }

          .items-table td {
            padding: 6px 3px;
            border-bottom: 1px dotted #bbb;
            text-align: center;
            vertical-align: middle;
          }

          .items-table th:first-child,
          .items-table td:first-child {
            width: 45%;
            text-align: right;
          }

          .items-table th:nth-child(2),
          .items-table td:nth-child(2) {
            width: 10%;
          }

          .items-table th:nth-child(3),
          .items-table td:nth-child(3) {
            width: 20%;
          }

          .items-table th:nth-child(4),
          .items-table td:nth-child(4) {
            width: 25%;
          }

          .product-cell strong {
            display: block;
            font-size: 0.9167rem;
          }

          .product-details {
            color: #666;
            font-size: 0.75rem;
            margin-top: 2px;
          }

          .line-total {
            font-weight: 900;
          }

          .has-return {
            background: #fff8ee;
          }

          .return-note {
            color: #b45309;
            font-size: 0.7083rem;
            font-weight: 800;
            margin-top: 2px;
          }


          .return-note {
            margin-top: 6px;
            padding: 5px;
            border-radius: 5px;
            background: #ffedd5;
            color: #9a3412;
            text-align: center;
            font-weight: 800;
            font-size: 0.8333rem;
          }

          .summary-box {
            border: 1px solid #999;
            border-radius: 8px;
            padding: 9px;
            margin-top: 10px;
          }

          .summary-row {
            display: flex;
            justify-content: space-between;
            gap: 10px;
            margin: 5px 0;
          }

          .discount {
            color: #b91c1c;
          }

          .final-total {
            margin-top: 7px;
            padding-top: 8px;
            border-top: 1px dashed #777;
            font-size: 1rem;
            font-weight: 800;
            color: #172554;
          }

          .paid {
            font-size: 1rem;
            font-weight: 800;
          }

          .remaining-zero {
            color: #15803d;
            font-weight: 900;
          }

          .remaining-debt {
            color: #c2410c;
            font-weight: 900;
          }

          .receipt-bottom {
            display: grid;
            grid-template-columns: 90px 1fr;
            align-items: center;
            gap: 10px;
            margin-top: 6px;
            padding-top: 5px;
            direction: ltr;
          }

          .qr-side {
            text-align: center;
          }

          .qr-side img {
            width: 68px;
            height: 68px;
            display: block;
            margin: 0 auto;
          }

          .qr-title {
            margin-top: 2px;
            font-size: 0.625rem;
            line-height: 1.2;
            font-weight: 700;
            white-space: nowrap;
            direction: rtl;
          }

          .thanks-side {
            direction: rtl;
            text-align: right;
            font-size: 1.0833rem;
            font-weight: 900;
            padding-right: 6px;
          }
            
          .engineer-footer {
            margin-top: 4px;
            padding-top: 4px;
            border-top: 1px dashed #bbb;
            text-align: center;
            font-size: 1rem;
            color: #555;
            line-height: 1.5;
          }

          @media print {
            body {
              margin: 0;
              padding: ${printSettings.receipt_padding_top_px}px ${printSettings.receipt_padding_right_px}px ${printSettings.receipt_padding_bottom_px}px ${printSettings.receipt_padding_left_px}px;
              background: #fff;
            }

            .receipt {
              width: ${printSettings.receipt_width_px}px;
              margin: 0 auto;
            }
          }

        
          /* THERMAL_HEADER_FIX */
          /* RECEIPT_INFO_LAYOUT_FIX_V2 */

          .receipt {
            max-width: 100%;
          }

          .store-main-row {
            min-width: 0;
          }

          .store-name {
            min-width: 0;
            max-width: 100%;
            white-space: normal;
            overflow-wrap: anywhere;
            line-height: 1.25;
          }

          .store-contact-row {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            gap: 4px;
            margin-top: 6px;
            font-size: 1em;
            width: 100%;
            min-width: 0;
          }

          .store-contact-item {
            justify-content: center;
            align-items: center;
            min-width: 0;
            max-width: 100%;
            gap: 5px;
            white-space: normal;
            line-height: 1.4;
            font-weight: 700;
          }

          .store-contact-item span {
            min-width: 0;
            overflow-wrap: anywhere;
            white-space: normal;
          }

          .store-contact-item.address {
            direction: rtl;
            text-align: center;
          }

          .contact-svg {
            display: block;
            width: 14px;
            height: 14px;
            flex: 0 0 14px;
          }

          .invoice-title-row {
            grid-template-columns:
              minmax(0, .9fr) minmax(0, 2fr);

            grid-template-areas: "number title" "date date";

            gap: 7px;
            padding: 8px 0;
            width: 100%;
            min-width: 0;
          }

          .invoice-number {
            grid-area: number;
            justify-self: start;
            min-width: 0;
            max-width: 100%;
            font-size: 1.17em;
            font-weight: 900;
            line-height: 1.3;
            padding: 5px 7px;
            overflow-wrap: anywhere;
          }

          .invoice-title {
            grid-area: title;
            justify-self: center;
            font-size: 1.6em;
            font-weight: 900;
            line-height: 1.3;
            text-align: center;
            white-space: normal;
          }

          .invoice-date {
            grid-area: date;
            justify-self: stretch;
            justify-content: center;
            align-items: center;
            width: 100%;
            min-width: 0;
            max-width: 100%;
            direction: ltr;
            text-align: center;
            font-size: 1em;
            font-weight: 800;
            line-height: 1.4;
            white-space: normal;
            gap: 5px;
          }

          .invoice-date span {
            min-width: 0;
            overflow-wrap: anywhere;
          }

          .date-svg {
            flex: 0 0 15px;
          }

          @media print {
            .receipt {
              max-width: 100%;
            }

            .header,
            .invoice-title-row {
              break-inside: avoid;
            }
          }

        
          /* COMPACT_RECEIPT_LAYOUT */

          .header {
            padding: 3px 0 4px;
          }

          .store-contact-row {
            gap: 2px;
            margin-top: 3px;
          }

          .store-contact-item {
            line-height: 1.25;
          }

          .invoice-title-row {
            gap: 3px;
            padding: 5px 0;
          }

          .invoice-number {
            padding: 3px 6px;
            line-height: 1.2;
          }

          .invoice-title {
            line-height: 1.2;
          }

          .invoice-date {
            line-height: 1.2;
          }

          .sale-info {
            grid-template-columns:
              repeat(3, minmax(0, 1fr));

            padding: 4px 0;
            gap: 4px 0;
          }

          .sale-info:has(> .sale-info-item:nth-child(4)) {
            grid-template-columns:
              repeat(2, minmax(0, 1fr));
          }

          .sale-info-item {
            padding: 2px 4px;
            min-width: 0;
          }

          .sale-info-item span {
            margin-bottom: 2px;
            font-size: .83rem;
            line-height: 1.2;
            overflow-wrap: anywhere;
          }

          .sale-info-item strong {
            font-size: .96rem;
            line-height: 1.3;
          }

          .sale-info-item:not(:last-child) {
            border-left: 0;
          }

          .sale-info-item + .sale-info-item {
            border-right: 1px dashed #aaa;
          }

          .sale-info:has(> .sale-info-item:nth-child(4))
            > .sale-info-item:nth-child(3) {
            border-right: 0;
          }

          .items-table {
            margin-top: 5px;
            margin-bottom: 6px;
          }

          .items-table th,
          .items-table td {
            overflow-wrap: anywhere;
          }

          .summary-box {
            margin-top: 6px;
          }

          .receipt-bottom {
            margin-top: 4px;
          }

          .qr-title {
            white-space: normal;
          }

          .thanks-side:only-child {
            grid-column: 1 / -1;
            padding: 0;
            text-align: center;
          }

          .engineer-footer {
            overflow-wrap: anywhere;
          }

        
          /* RECEIPT_INFO_LAYOUT_FIX_V3 */

          .invoice-title {
            grid-area: title;
            justify-self: end;
            width: 100%;
            text-align: right;
          }

          .sale-info {
            display: grid;
            width: 100%;
            min-width: 0;
            gap: 0;
            padding: 4px 0;
            direction: rtl;
          }

          .sale-info-default {
            grid-template-columns:
              repeat(3, minmax(0, 1fr));
          }

          .sale-info-four {
            grid-template-columns:
              repeat(2, minmax(0, 1fr));
          }

          .sale-info-four::after {
            content: none;
            display: none;
          }

          .sale-info > .sale-info-item {
            min-width: 0;
            padding: 4px 3px;
            border: 0;
          }

          .sale-info-default > .sale-info-item:nth-child(n+2) {
            border-right: 1px dashed #aaa;
          }

          .sale-info-four > .sale-info-item:nth-child(even) {
            border-right: 1px dashed #aaa;
          }

          .sale-info-four > .sale-info-item:nth-child(n+3) {
            border-top: 1px dashed #aaa;
          }

          .sale-info-item strong {
            overflow-wrap: anywhere;
            text-align: center;
          }

        
          /* RECEIPT_FINANCIAL_STATUS_V1 */

          .receipt-cancelled-notice {
            margin: 5px 0;
            padding: 6px 4px;
            border: 2px solid #222;
            border-radius: 5px;
            text-align: center;
            color: #111;
            font-size: .92rem;
            line-height: 1.4;
            overflow-wrap: anywhere;
          }

          .receipt-cancelled-notice strong {
            display: block;
            font-size: 1.3rem;
            font-weight: 900;
          }

          .receipt-historical-note {
            font-size: .9rem;
            text-align: center;
            font-weight: 900;
            margin-bottom: 5px;
            padding-bottom: 4px;
            border-bottom: 1px dashed #777;
          }

          .summary-row > *,
          .items-table td {
            min-width: 0;
            overflow-wrap: anywhere;
          }

          .items-table td div[style] {
            white-space: normal !important;
          }

        
          /* UNIFIED_CENTERED_STORE_HEADER_V1 */

          .store-main-row {
            justify-content: center;
            width: 100%;
            text-align: center;
          }

          .logo {
            margin: 0;
          }

          .store-name {
            text-align: center;
            justify-self: center;
            margin-inline: 0;
          }

          .store-contact-row {
            justify-content: center;
            text-align: center;
          }

          .store-contact-item {
            justify-content: center;
            text-align: center;
          }

          .store-contact-item.phone,
          .store-contact-item.address {
            justify-content: center;
            text-align: center;
          }

        
          .receipt-copy-number {
            display: block;
            text-align: center;
            direction: rtl;
            font-size: 1rem;
            font-weight: 900;
            line-height: 1.3;
            margin: 0 0 4px;
          }

        ${thermalReceiptLayoutCss(printSettings)}
</style>

      </head>

      <body>

        <div class="receipt">

        <div class="header">

          ${SALE_RECEIPT_COPY_MARKER}

          <div class="store-main-row">

            ${
              storeLogoUrl
                ? `
                  <img
                    class="logo"
                    src="${escapeHtml(storeLogoUrl)}"
                    alt="Logo"
                  />
                `
                : ''
            }

            <div class="store-name">
              ${escapeHtml(storeName)}
            </div>

          </div>

          ${
            storePhone || storeAddress
              ? `
                <div class="store-contact-row">

                  ${
                    storePhone
                      ? `
                        <div class="store-contact-item phone">

                          <svg
                            class="contact-svg"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                          >
                            <path d="M6.62 10.79a15.46 15.46 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.46.57 3.59a1 1 0 01-.25 1.02l-2.2 2.18z"/>
                          </svg>

                          <span>
                            ${escapeHtml(storePhone)}
                          </span>

                        </div>
                      `
                      : ''
                  }

                  ${
                    storeAddress
                      ? `
                        <div class="store-contact-item address">

                          <svg
                            class="contact-svg"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                          >
                            <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1112 6a2.5 2.5 0 010 5.5z"/>
                          </svg>

                          <span>
                            ${escapeHtml(storeAddress)}
                          </span>

                        </div>
                      `
                      : ''
                  }

                </div>
              `
              : ''
          }

        </div>
          

          <div class="invoice-title-row">

            <div class="invoice-number">
              #${escapeHtml(sale.id)}
            </div>

            <div class="invoice-title">
              فاتورة بيع
            </div>

            <div class="invoice-date">

              <svg
                class="date-svg"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="16"
                  rx="2"
                />

                <path d="M16 3v4M8 3v4M3 10h18" />

                <circle cx="17" cy="17" r="4" />

                <path d="M17 15v2.2l1.5 1" />
              </svg>

              <span>
                ${escapeHtml(
                  formatReceiptDate(sale.created_at, sale.business_date),
                )}
              </span>

            </div>

          </div>

          ${renderSaleInfoItems(sale, paymentText)}

          ${
            isCancelled
              ? `
                <div class="receipt-cancelled-notice">
                  <strong>فاتورة ملغاة</strong>
                  <div>لا يعتد بها كفاتورة بيع سارية</div>

                  ${
                    sale.cancelled_at
                      ? `<div>${escapeHtml(
                          formatReceiptDate(sale.cancelled_at),
                        )}</div>`
                      : ''
                  }

                  ${
                    sale.cancel_reason
                      ? `<div>${escapeHtml(sale.cancel_reason)}</div>`
                      : ''
                  }
                </div>
              `
              : ''
          }

          ${
            String(sale.notes || '').trim()
              ? `
                <div
                  style="
                    margin: 8px 0;
                    padding: 7px 8px;
                    border: 1px solid #ddd;
                    border-radius: 5px;
                    text-align: right;
                    line-height: 1.5;
                  "
                >
                  <strong>ملاحظة:</strong>
                  ${escapeHtml(sale.notes)}
                </div>
              `
              : ''
          }

          <table class="items-table">
            <thead>
              <tr>
                <th>الصنف</th>
                <th>ك</th>
                <th>السعر</th>
                <th>الإجمالي</th>
              </tr>
            </thead>

            <tbody>
              ${itemRows}
            </tbody>
          </table>

          <div class="summary-box">

            ${
              isCancelled
                ? `<div class="receipt-historical-note">
                    بيانات الفاتورة التاريخية
                  </div>`
                : ''
            }

            <div class="summary-row">
              <span>قبل الخصومات</span>
              <strong>
                ${money(sale.list_sub_total ?? sale.sub_total)}
              </strong>
            </div>

            ${
              Number(sale.product_discount_value || 0) > 0
                ? `
                  <div class="summary-row discount">
                    <span>خصم المنتج</span>
                    <strong>
                      -${money(sale.product_discount_value)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(sale.discount_value || 0) > 0
                ? `
                  <div class="summary-row discount">
                    <span>الخصم</span>
                    <strong>
                      -${money(sale.discount_value)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(sale.promotion_discount_value || 0) > 0
                ? `
                  <div class="summary-row discount">
                    <span>
                      عرض ${escapeHtml(sale.promotion_name || '')}
                    </span>

                    <strong>
                      -${money(sale.promotion_discount_value)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(sale.loyalty_discount_value || 0) > 0
                ? `
                  <div class="summary-row discount">
                    <span>خصم النقاط</span>
                    <strong>
                      -${money(sale.loyalty_discount_value)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(sale.exchange_discount_value || 0) > 0
                ? `
                  <div class="summary-row discount">
                    <span>خصم الاستبدال</span>
                    <strong>
                      -${money(sale.exchange_discount_value)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              finance.totalReturns > 0
                ? `
                  <div class="summary-row">
                    <span>
                      المرتجعات
                    </span>
                    <strong>
                      -${money(finance.totalReturns)}
                    </strong>
                  </div>
                `
                : ''
            }

            <div class="summary-row final-total">
              <span>
                ${
                  finance.totalReturns > 0
                    ? 'الصافي النهائي'
                    : 'الإجمالي النهائي'
                }
              </span>

              <strong>
                ${money(finance.netTotal)}
                ج.م
              </strong>
            </div>

            <div class="summary-row paid">
              <span>
                ${hasReceiptAdjustments ? 'صافي المسدد' : 'المدفوع'}
              </span>
              <strong>
                ${money(
                  hasReceiptAdjustments
                    ? finance.netPaidAmount
                    : finance.receivedAmount,
                )}
                ج.م
              </strong>
            </div>

            ${
              finance.changeAmount > 0
                ? `
                  <div class="summary-row">
                    <span>
                      ${
                        hasReceiptAdjustments
                          ? 'الباقي عند البيع'
                          : 'الباقي للعميل'
                      }
                    </span>

                    <strong class="remaining-zero">
                      ${money(finance.changeAmount)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              finance.remainingAmount > 0
                ? `
                  <div class="summary-row">
                    <span>المديونية</span>

                    <strong class="remaining-debt">
                      ${money(finance.remainingAmount)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

          </div>

          <div class="receipt-bottom">

            ${
              qrDataUrl
                ? `
                  <div class="qr-side">

                    <img
                      src="${qrDataUrl}"
                      alt="QR Code"
                    />

                    <div class="qr-title">
                      امسح الكود للتواصل معنا
                    </div>

                  </div>
                `
                : ''
            }

            <div class="thanks-side">
              شكرًا لتعاملكم معنا
            </div>

          </div>

          <div class="engineer-footer">
            ${escapeHtml(ENGINEER_FOOTER)}
          </div>

        </div>

      </body>

    </html>
  `;
}

export async function printSaleReceiptHtml(options: {
  receipt: SaleReceiptData;
  returnHistory?: any[];
  printSource?: 'sale' | 'history';
  onBlocked?: () => void;
  onError?: (message: string) => void;
}) {
  try {
    const storeInfo = await loadReceiptStoreInfo();
    const printSettings = await loadReceiptPrintSettings();
    const qrDataUrl = await buildReceiptQrDataUrl(storeInfo);
    const html = buildSaleReceiptHtml(
      options.receipt,
      options.returnHistory || [],
      storeInfo,
      qrDataUrl,
      printSettings,
    );
    const result = await printTrackedReceipt({
      kind: 'sale',
      id: Number(options.receipt.sale.id),
      html,
      silent: printSettings.receipt_silent_print,
      source: options.printSource,
      paperWidth: trackedReceiptPaperWidth(printSettings),
    });
    if (result.canceled) return true;
    if (!result.ok) {
      if (options.onError)
        options.onError(result.message || 'تعذر طباعة الفاتورة');
      else options.onBlocked?.();
    }
    return result.ok;
  } catch (error) {
    if (options.onError)
      options.onError(
        error instanceof Error ? error.message : 'تعذر طباعة الفاتورة',
      );
    else options.onBlocked?.();
    return false;
  }
}
