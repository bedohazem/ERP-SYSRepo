import { thermalReceiptLayoutCss } from './thermal-receipt-layout';
import {
  DEFAULT_RECEIPT_PRINT_SETTINGS,
  ENGINEER_FOOTER,
  buildReceiptQrDataUrl,
  escapeHtml,
  formatReceiptDate,
  loadReceiptPrintSettings,
  loadReceiptStoreInfo,
  money,
  type ReceiptPrintSettings,
  type StoreReceiptInfo,
} from './receiptPrint';

import { getPaymentMethodShortLabel } from './payment-method';
import {
  printTrackedReceipt,
  trackedReceiptPaperWidth,
} from './tracked-receipt-dialog';

export function buildSaleExchangeReceiptHtml(
  exchange: any,
  storeInfo: StoreReceiptInfo = {},
  qrDataUrl = '',
  printSettings: ReceiptPrintSettings = DEFAULT_RECEIPT_PRINT_SETTINGS,
) {
  const code = exchange.code || `EXC-${String(exchange.id).padStart(5, '0')}`;

  const storeName = String(storeInfo.app_name || 'ERP Store').trim();

  const storePhone = String(storeInfo.store_phone || '').trim();

  const storeAddress = String(storeInfo.store_address || '').trim();

  const logo = String(storeInfo.app_logo_url || '').trim();

  const rows = (Array.isArray(exchange.items) ? exchange.items : [])
    .map((item: any) => {
      const oldDetails = [item.old_size, item.old_color]
        .filter(Boolean)
        .join(' / ');

      const newDetails = [item.new_size, item.new_color]
        .filter(Boolean)
        .join(' / ');

      return `
            <tr>
              <td>
                <strong>
                  ${escapeHtml(item.old_product_name || '—')}
                </strong>

                ${oldDetails ? `<small>${escapeHtml(oldDetails)}</small>` : ''}

                ${
                  Number(item.old_list_unit_price ?? item.old_unit_price) >
                  Number(item.old_unit_price)
                    ? `
                      <div style="font-size: 0.75rem;color:#666;">
                        قبل
                        <span style="text-decoration:line-through;font-weight:700;">
                          ${money(item.old_list_unit_price)}
                        </span>
                      </div>

                      <div style="font-weight:900;">
                        ${money(item.old_unit_price)}
                        ج.م
                      </div>
                    `
                    : `
                      <div>
                        ${money(item.old_unit_price)}
                        ج.م
                      </div>
                    `
                }
              </td>

              <td class="arrow">
                ←
              </td>

              <td>
                <strong>
                  ${escapeHtml(item.new_product_name || '—')}
                </strong>

                ${newDetails ? `<small>${escapeHtml(newDetails)}</small>` : ''}

                ${
                  Number(item.new_list_unit_price ?? item.new_unit_price) >
                  Number(item.new_unit_price)
                    ? `
                      <div style="font-size: 0.75rem;color:#666;">
                        قبل
                        <span style="text-decoration:line-through;font-weight:700;">
                          ${money(item.new_list_unit_price)}
                        </span>
                      </div>

                      <div style="font-weight:900;">
                        ${money(item.new_unit_price)}
                        ج.م
                      </div>
                    `
                    : `
                      <div>
                        ${money(item.new_unit_price)}
                        ج.م
                      </div>
                    `
                }
              </td>
            </tr>
          `;
    })
    .join('');

  const difference = Number(exchange.difference_amount || 0);

  const statusText = exchange.replacement_exchange_id
    ? 'تم تعديله'
    : exchange.cancelled_at
      ? 'ملغي'
      : Number(exchange.is_replacement || 0) === 1
        ? 'نسخة معدلة'
        : 'فعال';

  return `
    <!doctype html>

    <html lang="ar" dir="rtl">

      <head>

        <meta charset="UTF-8" />

        <title>
          ${escapeHtml(code)}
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
            width: ${printSettings.receipt_width_px}px;
            max-width: 100%;
            margin: 0 auto;
          }

          .store {
            text-align: center;
            border-bottom:
              1px dashed #777;
            padding-bottom: 8px;
          }

          .logo {
            width: 46px;
            height: 46px;
            object-fit: cover;
            border-radius: 50%;
            display: block;
            margin: 0 auto 5px;
          }

          .store-name {
            font-size: 1.5rem;
            font-weight: 900;
          }

          .contact {
            margin-top: 4px;
            font-size: 0.75rem;
          }

          .title {
            text-align: center;
            padding: 10px 0;
            border-bottom:
              1px dashed #777;
          }

          .title strong {
            display: block;
            font-size: 1.4167rem;
          }

          .code {
            margin-top: 4px;
            font-weight: 900;
          }

          .meta {
            display: grid;
            gap: 4px;
            margin: 8px 0;
            font-size: 0.8333rem;
          }

          .meta-row,
          .summary-row {
            display: flex;
            justify-content:
              space-between;
            gap: 8px;
          }

          table {
            width: 100%;
            border-collapse:
              collapse;
            margin: 10px 0;
          }

          th,
          td {
            border-bottom:
              1px dotted #aaa;
            padding: 6px 3px;
            vertical-align: top;
            font-size: 0.7917rem;
          }

          th {
            font-weight: 900;
          }

          td small {
            display: block;
            color: #666;
            margin-top: 2px;
          }

          .arrow {
            width: 24px;
            text-align: center;
            vertical-align: middle;
            font-size: 1.3333rem;
            font-weight: 900;
          }

          .summary {
            border:
              1px solid #999;
            border-radius: 7px;
            padding: 8px;
            display: grid;
            gap: 6px;
          }

          .difference {
            font-size: 1.0833rem;
            font-weight: 900;
            border-top:
              1px dashed #999;
            padding-top: 6px;
          }

          .cancelled {
            margin-top: 8px;
            padding: 7px;
            border:
              1px solid #b91c1c;
            border-radius: 6px;
            color: #991b1b;
            font-weight: 900;
            text-align: center;
          }

          .reason {
            margin-top: 8px;
            font-size: 0.75rem;
          }

          .qr {
            width: 80px;
            height: 80px;
            display: block;
            margin: 10px auto 4px;
          }

          .footer {
            margin-top: 10px;
            padding-top: 6px;
            border-top:
              1px dashed #aaa;
            text-align: center;
            font-size: 0.6667rem;
          }
        
          .store-name,
          .contact,
          .meta-row > *,
          .summary-row > * {
            min-width: 0;
            overflow-wrap: anywhere;
          }

          table {
            table-layout: fixed;
          }

          td,
          th {
            overflow-wrap: anywhere;
          }

          .footer {
            overflow-wrap: anywhere;
          }

          @media print {
            body {
              margin: 0;
              padding:
                ${printSettings.receipt_padding_top_px}px
                ${printSettings.receipt_padding_right_px}px
                ${printSettings.receipt_padding_bottom_px}px
                ${printSettings.receipt_padding_left_px}px;
            }

            .receipt {
              width: ${printSettings.receipt_width_px}px;
              max-width: 100%;
              margin: 0 auto;
            }

            tr,
            .summary {
              break-inside: avoid;
            }
          }

        
          
          /* UNIFIED_CENTERED_STORE_HEADER_V1 */

          .store {
            text-align: center;
            padding: 3px 0 4px;
          }

          .store-main-row {
            display: flex;
            align-items: center;
            justify-content: center;
            direction: ltr;
            width: 100%;
            min-width: 0;
            gap: 7px;
          }

          .store .logo {
            width: 48px;
            height: 48px;
            flex-shrink: 0;
            margin: 0;
            display: block;
            object-fit: cover;
            border-radius: 50%;
          }

          .store .store-name {
            font-size: 1.6em;
            font-weight: 900;
            line-height: 1.3;
            min-width: 0;
            max-width: 100%;
            text-align: center;
            overflow-wrap: anywhere;
          }

          .store .contact {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            direction: rtl;
            text-align: center;
            gap: 2px;
            margin-top: 3px;
            font-size: 1rem;
            line-height: 1.4;
            font-weight: 700;
          }

          .store .contact span {
            min-width: 0;
            overflow-wrap: anywhere;
          }

          .store .contact .phone {
            direction: ltr;
          }

          .store .contact .address {
            direction: rtl;
          }

        ${thermalReceiptLayoutCss(printSettings)}
</style>

      </head>

      <body>

        <div class="receipt">

          <div class="store">

            <div class="store-main-row">

              ${
                logo
                  ? `
                    <img
                      class="logo"
                      src="${escapeHtml(logo)}"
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
                  <div class="contact">
                    ${
                      storePhone
                        ? `<span class="phone">${escapeHtml(storePhone)}</span>`
                        : ''
                    }

                    ${
                      storeAddress
                        ? `<span class="address">${escapeHtml(storeAddress)}</span>`
                        : ''
                    }
                  </div>
                `
                : ''
            }

          </div>

          <div class="title">
            <strong>
              إيصال استبدال
            </strong>

            <div class="code">
              ${escapeHtml(code)}
            </div>
          </div>

          <div class="meta">

            <div class="meta-row">
              <span>
                الفاتورة الأصلية
              </span>

              <strong>
                #${escapeHtml(exchange.original_sale_id)}
              </strong>
            </div>

            <div class="meta-row">
              <span>التاريخ</span>

              <strong>
                <bdi dir="ltr">${escapeHtml(formatReceiptDate(exchange.created_at))}</bdi>
              </strong>
            </div>

            <div class="meta-row">
              <span>العميل</span>

              <strong>
                ${escapeHtml(exchange.customer_name || 'عميل نقدي')}
              </strong>
            </div>

            <div class="meta-row">
              <span>الكاشير</span>

              <strong>
                ${escapeHtml(exchange.cashier_name || '—')}
              </strong>
            </div>

            <div class="meta-row">
              <span>الحالة</span>

              <strong>
                ${escapeHtml(statusText)}
              </strong>
            </div>

          </div>

          <table>
            <thead>
              <tr>
                <th>القديم</th>
                <th></th>
                <th>الجديد</th>
              </tr>
            </thead>

            <tbody>
              ${rows}
            </tbody>
          </table>

          <div class="summary">

            <div class="summary-row">
              <span>
                القيمة قبل الاستبدال
              </span>

              <strong>
                ${money(exchange.old_group_total)}
                ج.م
              </strong>
            </div>

            <div class="summary-row">
              <span>
                القيمة بعد الاستبدال
              </span>

              <strong>
                ${money(exchange.new_group_total)}
                ج.م
              </strong>
            </div>

            ${
              Number(exchange.old_product_discount_value || 0) > 0 ||
              Number(exchange.new_product_discount_value || 0) > 0
                ? `
                  <div class="summary-row">
                    <span>
                      خصم المنتج
                    </span>

                    <strong>
                      ${money(exchange.old_product_discount_value || 0)}
                      →
                      ${money(exchange.new_product_discount_value || 0)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(exchange.exchange_discount_value || 0) > 0
                ? `
                  <div class="summary-row">
                    <span>خصم الاستبدال</span>
                    <strong>
                      ${money(exchange.exchange_discount_value)} ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            <div class="summary-row difference">
              <span>
                فرق الاستبدال
              </span>

              <strong>
                ${difference > 0 ? '+' : ''}${money(difference)}
                ج.م
              </strong>
            </div>

            ${
              Number(exchange.cash_collection_amount || 0) > 0
                ? `
                  <div class="summary-row">
                    <span>
                      تحصيل كاش
                    </span>
                    <strong>
                      ${money(exchange.cash_collection_amount)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(exchange.cash_refund_amount || 0) > 0
                ? `
                  <div class="summary-row">
                    <span>
                      رد كاش
                    </span>
                    <strong>
                      ${money(exchange.cash_refund_amount)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(exchange.debt_reduction_amount || 0) > 0
                ? `
                  <div class="summary-row">
                    <span>
                      خفض مديونية
                    </span>
                    <strong>
                      ${money(exchange.debt_reduction_amount)}
                      ج.م
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(exchange.loyalty_earned_points_adjustment || 0) !== 0
                ? `
                  <div class="summary-row">
                    <span>
                      تعديل نقاط مكتسبة
                    </span>
                    <strong>
                      ${escapeHtml(exchange.loyalty_earned_points_adjustment)}
                    </strong>
                  </div>
                `
                : ''
            }

            ${
              Number(exchange.loyalty_redeemed_points_adjustment || 0) !== 0
                ? `
                  <div class="summary-row">
                    <span>
                      تعديل نقاط مستخدمة
                    </span>
                    <strong>
                      ${escapeHtml(exchange.loyalty_redeemed_points_adjustment)}
                    </strong>
                  </div>
                `
                : ''
            }

            <div class="summary-row">
              <span>
                حساب التسوية
              </span>

              <strong>
                ${escapeHtml(
                  getPaymentMethodShortLabel(exchange.payment_method),
                )}
              </strong>
            </div>

          </div>

          ${
            exchange.reason
              ? `
                <div class="reason">
                  سبب الاستبدال:
                  ${escapeHtml(exchange.reason)}
                </div>
              `
              : ''
          }

          ${
            exchange.cancelled_at
              ? `
                <div class="cancelled">
                  ${statusText}${Number(exchange.replacement_exchange_id || 0) > 0 ? ` إلى EXC-${String(exchange.replacement_exchange_id).padStart(5, '0')}` : ''}

                  ${
                    exchange.cancel_reason
                      ? `<div>
                          ${escapeHtml(exchange.cancel_reason)}
                        </div>`
                      : ''
                  }
                </div>
              `
              : ''
          }

          ${
            qrDataUrl
              ? `
                <img
                  class="qr"
                  src="${qrDataUrl}"
                  alt="QR"
                />
              `
              : ''
          }

          <div class="footer">
            ${escapeHtml(ENGINEER_FOOTER)}
          </div>

        </div>

      </body>

    </html>
  `;
}

export async function printSaleExchangeReceiptHtml(options: {
  exchange: any;
  onBlocked?: () => void;
  onError?: (message: string) => void;
}) {
  try {
    const storeInfo = await loadReceiptStoreInfo();
    const printSettings = await loadReceiptPrintSettings();
    const qrDataUrl = await buildReceiptQrDataUrl(storeInfo);
    const html = buildSaleExchangeReceiptHtml(
      options.exchange,
      storeInfo,
      qrDataUrl,
      printSettings,
    );
    const result = await printTrackedReceipt({
      kind: 'exchange',
      id: Number(options.exchange.id),
      html,
      silent: printSettings.receipt_silent_print,
      source: 'history',
      paperWidth: trackedReceiptPaperWidth(printSettings),
    });
    if (result.canceled) return true;
    if (!result.ok) {
      if (options.onError)
        options.onError(result.message || 'تعذر طباعة إيصال الاستبدال');
      else options.onBlocked?.();
    }
    return result.ok;
  } catch (error) {
    if (options.onError)
      options.onError(
        error instanceof Error ? error.message : 'تعذر طباعة إيصال الاستبدال',
      );
    else options.onBlocked?.();
    return false;
  }
}
