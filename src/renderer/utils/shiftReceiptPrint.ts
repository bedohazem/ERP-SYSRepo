import {
  DEFAULT_RECEIPT_PRINT_SETTINGS,
  ENGINEER_FOOTER,
  escapeHtml,
  formatReceiptDate,
  loadReceiptPrintSettings,
  loadReceiptStoreInfo,
  money,
  type ReceiptPrintSettings,
  type StoreReceiptInfo,
} from './receiptPrint';

export type ShiftCloseReceiptData = {
  shift_id: number;

  cashier_name: string;

  opened_at: string;

  closed_at?: string | null;

  closing_counted_amount: number;

  left_for_next_shift: number;

  safe_transfer_amount?: number | null;
};

export type ShiftReceiptPrintResult = {
  ok: boolean;
  canceled?: boolean;
  message?: string;
};

export function getStoredShiftCloseReceiptData(
  shift: {
    id: number;
    status: string;
    opened_by_name?: string | null;
    opened_at: string;
    closed_at?: string | null;
    closing_counted_amount?: number | null;
    left_for_next_shift?: number | null;
    safe_transfer_amount?: number | null;
  },
  fallbackName = '—',
): ShiftCloseReceiptData | null {
  if (
    shift.status !== 'closed' ||
    !shift.closed_at ||
    !shift.opened_at ||
    shift.closing_counted_amount == null ||
    shift.left_for_next_shift == null
  ) {
    return null;
  }

  const counted = Number(shift.closing_counted_amount);
  const left = Number(shift.left_for_next_shift);

  if (
    !Number.isFinite(counted) ||
    !Number.isFinite(left) ||
    counted < 0 ||
    left < 0 ||
    left > counted
  ) {
    return null;
  }

  const transferred =
    shift.safe_transfer_amount == null
      ? counted - left
      : Number(shift.safe_transfer_amount);

  if (!Number.isFinite(transferred) || transferred < 0) {
    return null;
  }

  return {
    shift_id: Number(shift.id),
    cashier_name: shift.opened_by_name || fallbackName,
    opened_at: shift.opened_at,
    closed_at: shift.closed_at,
    closing_counted_amount: counted,
    left_for_next_shift: left,
    safe_transfer_amount: transferred,
  };
}

export function buildShiftCloseReceiptHtml(
  data: ShiftCloseReceiptData,
  storeInfo: StoreReceiptInfo = {},
  printSettings: ReceiptPrintSettings = DEFAULT_RECEIPT_PRINT_SETTINGS,
) {
  const storeName = String(storeInfo.app_name || 'ERP Store').trim();

  const storeLogoUrl = String(storeInfo.app_logo_url || '').trim();

  const storePhone = String(storeInfo.store_phone || '').trim();

  const storeAddress = String(storeInfo.store_address || '').trim();

  const closingAmount = Math.max(0, Number(data.closing_counted_amount || 0));

  const leftAmount = Math.max(0, Number(data.left_for_next_shift || 0));

  const safeTransferAmount = Math.max(
    0,
    Number(data.safe_transfer_amount ?? closingAmount - leftAmount),
  );

  const closedAt = data.closed_at || new Date().toISOString();

  return `
    <!doctype html>

    <html lang="ar" dir="rtl">

    <head>
      <meta charset="UTF-8" />

      <title>
        إيصال إغلاق شفت #${escapeHtml(data.shift_id)}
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

          font-family:
            Arial,
            Tahoma,
            sans-serif;

          font-size:
            ${printSettings.receipt_font_size_px}px;
        }

        .receipt {
          width: 280px;
          margin: 0 auto;
        }

        .header {
          padding:
            5px 0 7px;

          border-bottom:
            1px solid #222;
        }

        .store-main-row {
          display: flex;
          align-items: center;

          justify-content:
            flex-start;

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

          white-space:
            nowrap;
        }

        .contact-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-top: 5px;
          direction: ltr;
          font-size: 0.7917rem;
          color: #222;
          font-weight: 700;
        }

        .title-row {
          display: grid;
          grid-template-columns: 58px 1fr 125px;
          align-items: center;
          gap: 7px;
          padding: 7px 0;
          direction: ltr;
          border-bottom: 1px dashed #999;
        }

        .shift-number {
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

        .title {
          justify-self: center;
          direction: rtl;
          text-align: center;
          white-space: nowrap;
          font-size: 1.4167rem;
          font-weight: 900;
          line-height: 1;
        }

        .date {
          justify-self: end;
          text-align: right;
          direction: ltr;
          white-space: nowrap;
          color: #222;
          font-size: 0.8333rem;
          font-weight: 700;
        }

        .cashier-box {
          padding:
            9px 0;

          border-bottom:
            1px dashed #999;

          display: grid;

          gap: 5px;
        }

        .row {
          display: flex;

          justify-content:
            space-between;

          align-items:
            center;

          gap: 10px;
        }

        .label {
          color:
            #555;

          font-size: 0.8333rem;
        }

        .value {
          font-weight:
            900;

          text-align:
            left;
        }

        .amount-box {
          margin-top:
            10px;

          padding:
            10px;

          border:
            1px solid #999;

          border-radius:
            8px;

          display: grid;

          gap: 8px;
        }

        .amount-row {
          display: flex;

          justify-content:
            space-between;

          align-items:
            center;

          gap: 8px;
        }

        .amount-row strong {
          direction: ltr;
        }

        .main-amount {
          padding-bottom:
            8px;

          border-bottom:
            1px dashed #999;

          font-size: 1rem;
        }

        .review-note {
          margin-top:
            10px;

          padding:
            7px;

          border:
            1px dashed #777;

          border-radius:
            7px;

          text-align:
            center;

          font-size: 0.75rem;

          font-weight:
            800;
        }

        .signatures {
          display: grid;

          grid-template-columns:
            1fr 1fr;

          gap: 14px;

          margin-top:
            18px;

          font-size: 0.75rem;

          text-align:
            center;
        }

        .signature-line {
          padding-top:
            18px;

          border-top:
            1px solid #777;
        }

        .footer {
          margin-top:
            12px;

          padding-top:
            5px;

          border-top:
            1px dashed #bbb;

          text-align:
            center;

          font-size: 0.6667rem;

          color:
            #555;
        }

        @media print {
          body {
            margin: 0;

            padding:
              ${printSettings.receipt_padding_top_px}px
              ${printSettings.receipt_padding_right_px}px
              ${printSettings.receipt_padding_bottom_px}px
              ${printSettings.receipt_padding_left_px}px;

            background:
              #fff;
          }

          .receipt {
            width:
              ${printSettings.receipt_width_px}px;

            margin:
              0 auto;
          }
        }
      
        /* THERMAL_HEADER_FIX */

        html {
          direction: ltr;
          margin: 0;
          min-width: 0;
          max-width: 100%;
        }

        body {
          direction: ltr;
          box-sizing: border-box;
          min-width: 0;
          max-width: 100%;
          line-height: 1.4;
        }

        .receipt {
          direction: rtl;
          width: ${printSettings.receipt_width_px}px;
          max-width: 100%;
          min-width: 0;
          margin: 0 auto;
          box-sizing: border-box;
        }

        .store-main-row {
          justify-content: center;
          min-width: 0;
          gap: 7px;
        }

        .store-name {
          font-size: 1.6em;
          line-height: 1.3;
          min-width: 0;
          max-width: 100%;
          white-space: normal;
          overflow-wrap: anywhere;
        }

        .contact-row {
          display: grid;
          grid-template-columns: minmax(0, 1fr);
          text-align: center;
          direction: rtl;
          gap: 4px;
          font-size: 1em;
        }

        .contact-row span {
          min-width: 0;
          overflow-wrap: anywhere;
        }

        .title-row {
          grid-template-columns:
            minmax(0, .9fr) minmax(0, 2fr);

          grid-template-areas: "number title" "date date";

          width: 100%;
          min-width: 0;
          gap: 7px;
          padding: 8px 0;
        }

        .shift-number {
          grid-area: number;
          justify-self: start;
          font-size: 1.17em;
          font-weight: 900;
          min-width: 0;
          max-width: 100%;
          overflow-wrap: anywhere;
        }

        .title {
          grid-area: title;
          justify-self: center;
          font-size: 1.5em;
          font-weight: 900;
          line-height: 1.3;
          white-space: normal;
          text-align: center;
        }

        .date {
          grid-area: date;
          justify-self: stretch;
          font-size: 1em;
          text-align: center;
          direction: ltr;
          white-space: normal;
          min-width: 0;
          overflow-wrap: anywhere;
        }

        .cashier-box {
          gap: 7px;
        }

        .row {
          min-width: 0;
          align-items: flex-start;
          gap: 7px;
        }

        .label {
          font-size: .95em;
          color: #222;
          flex: 1;
          min-width: 0;
        }

        .value {
          font-size: 1em;
          max-width: 65%;
          min-width: 0;
          overflow-wrap: anywhere;
        }

        .cashier-box .row:nth-child(n+2) .value {
          direction: ltr;
          unicode-bidi: isolate;
        }

        .amount-box {
          width: 100%;
          min-width: 0;
          padding: 8px;
          border-color: #333;
        }

        .amount-row {
          gap: 6px;
        }

        .amount-row span {
          flex: 1;
          min-width: 0;
          overflow-wrap: anywhere;
        }

        .amount-row strong {
          min-width: 0;
          max-width: 50%;
          overflow-wrap: anywhere;
          font-size: 1.1em;
        }

        .main-amount {
          font-size: 1em;
        }

        .review-note {
          font-size: .95em;
          line-height: 1.4;
          overflow-wrap: anywhere;
        }

        .signatures {
          margin-top: 28px;
          font-size: .95em;
          grid-template-columns:
            repeat(2, minmax(0, 1fr));
        }

        .footer {
          font-size: .85em;
          overflow-wrap: anywhere;
        }

        @media print {
          @page {
            margin: 0;
          }

          html,
          body {
            width: auto;
            min-width: 0;
            max-width: 100%;
            margin: 0;
            direction: ltr;
          }

          body {
            padding:
              ${printSettings.receipt_padding_top_px}px
              ${printSettings.receipt_padding_right_px}px
              ${printSettings.receipt_padding_bottom_px}px
              ${printSettings.receipt_padding_left_px}px;
          }

          .receipt {
            direction: rtl;
            width: ${printSettings.receipt_width_px}px;
            max-width: 100%;
            margin: 0 auto;
          }

          .header,
          .title-row,
          .amount-box,
          .signatures {
            break-inside: avoid;
          }
        }

      
        /* COMPACT_RECEIPT_LAYOUT */

        .header {
          padding: 3px 0 4px;
        }

        .contact-row {
          gap: 2px;
          margin-top: 3px;
        }

        .title-row {
          gap: 3px;
          padding: 5px 0;
        }

        .cashier-box {
          gap: 4px;
          padding: 6px 0;
        }

        .amount-box {
          margin-top: 6px;
          gap: 6px;
        }

        .review-note {
          margin-top: 6px;
          padding: 5px;
        }

        .footer {
          margin-top: 8px;
        }

      </style>
    </head>

    <body>

      <div class="receipt">

        <div class="header">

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
                <div class="contact-row">

                  <span>
                    ${escapeHtml(storePhone)}
                  </span>

                  <span>
                    ${escapeHtml(storeAddress)}
                  </span>

                </div>
              `
              : ''
          }

        </div>

        <div class="title-row">

          <div class="shift-number">
            #${escapeHtml(data.shift_id)}
          </div>

          <div class="title">
            إيصال إغلاق شفت
          </div>

          <div class="date">
            ${escapeHtml(formatReceiptDate(closedAt))}
          </div>

        </div>

        <div class="cashier-box">

          <div class="row">

            <span class="label">
              الكاشير
            </span>

            <strong class="value">
              ${escapeHtml(data.cashier_name || '—')}
            </strong>

          </div>

          <div class="row">

            <span class="label">
              فتح الشفت
            </span>

            <strong class="value">
              ${escapeHtml(formatReceiptDate(data.opened_at))}
            </strong>

          </div>

          <div class="row">

            <span class="label">
              إغلاق الشفت
            </span>

            <strong class="value">
              ${escapeHtml(formatReceiptDate(closedAt))}
            </strong>

          </div>

        </div>

        <div class="amount-box">

          <div class="amount-row main-amount">

            <span>
              المبلغ الفعلي بعد العد
            </span>

            <strong>
              ${money(closingAmount)}
              ج.م
            </strong>

          </div>

          <div class="amount-row">

            <span>
              المتروك للشفت التالي
            </span>

            <strong>
              ${money(leftAmount)}
              ج.م
            </strong>

          </div>

          <div class="amount-row">

            <span>
              المسلم للخزنة الآمنة
            </span>

            <strong>
              ${money(safeTransferAmount)}
              ج.م
            </strong>

          </div>

        </div>

        <div class="review-note">
          تم إغلاق الشفت وإرسال نتيجة الجرد للمراجعة
        </div>

        <div class="signatures">

          <div class="signature-line">
            توقيع الكاشير
          </div>

          <div class="signature-line">
            توقيع المستلم
          </div>

        </div>

        <div class="footer">
          ${escapeHtml(ENGINEER_FOOTER)}
        </div>

      </div>

    </body>

    </html>
  `;
}

export async function printShiftCloseReceipt(
  data: ShiftCloseReceiptData,
): Promise<ShiftReceiptPrintResult> {
  const storeInfo = await loadReceiptStoreInfo();

  const printSettings = await loadReceiptPrintSettings();

  const html = buildShiftCloseReceiptHtml(data, storeInfo, printSettings);

  if (printSettings.receipt_silent_print) {
    try {
      const result = await window.api.printHtmlSilent({
        html,
      });

      if (!result?.ok) {
        return {
          ok: false,

          message: result?.message || 'تعذر طباعة إيصال الشفت',
        };
      }

      return {
        ok: true,
      };
    } catch (error) {
      return {
        ok: false,

        message:
          error instanceof Error ? error.message : 'تعذر طباعة إيصال الشفت',
      };
    }
  }

  try {
    const result = await window.api.printHtmlWithDialog({
      html,
      previewHeight: 700,
      previewWidth: 420,
    });

    if (result?.canceled) {
      return {
        ok: false,
        canceled: true,
      };
    }

    return {
      ok: Boolean(result?.ok),
      message: result?.ok
        ? undefined
        : result?.message || 'تعذر طباعة إيصال الشفت',
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : 'تعذر طباعة إيصال الشفت',
    };
  }
}
