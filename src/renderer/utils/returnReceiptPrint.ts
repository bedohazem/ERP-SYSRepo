import { thermalReceiptLayoutCss } from './thermal-receipt-layout';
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
import { getPaymentMethodShortLabel } from './payment-method';
import {
  printTrackedReceipt,
  trackedReceiptPaperWidth,
} from './tracked-receipt-dialog';

export function buildSaleReturnReceiptHtml(
  ret: any,
  store: StoreReceiptInfo = {},
  settings: ReceiptPrintSettings = DEFAULT_RECEIPT_PRINT_SETTINGS,
) {
  const rows = (Array.isArray(ret.items) ? ret.items : [])
    .map(
      (item: any) =>
        `<tr><td>${escapeHtml(item.product_name || '—')}<small>${escapeHtml([item.size, item.color].filter(Boolean).join(' / '))}</small></td><td>${escapeHtml(item.quantity)}</td><td>${money(item.unit_price)}</td><td>${money(item.line_total)}</td></tr>`,
    )
    .join('');
  const row = (label: string, value: unknown) =>
    `<div class="line"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
  const amount = (label: string, value: number) =>
    row(label, `${money(value)} ج.م`);
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>إيصال مرتجع</title><style>
    *{box-sizing:border-box}html{font-size:${settings.receipt_font_size_px}px}body{margin:0;padding:10px;color:#111;background:#fff;font-family:Arial,Tahoma,sans-serif;font-size:1rem;line-height:1.4}.receipt{width:${settings.receipt_width_px}px;max-width:100%;margin:0 auto;overflow-wrap:anywhere}.header{text-align:center;border-bottom:1px dashed #777;padding:3px 0 5px}.store-main-row{display:flex;direction:ltr;align-items:center;justify-content:center;gap:7px;min-width:0}.logo{width:48px;height:48px;border-radius:50%;object-fit:cover;flex-shrink:0}.store-name{font-size:1.6rem;font-weight:900;min-width:0;overflow-wrap:anywhere}.contact{margin-top:3px;font-weight:700}.title{text-align:center;font-size:1.35rem;font-weight:900;padding:6px 0}.meta,.summary{padding:5px 0;border-top:1px dashed #888}.line{display:flex;justify-content:space-between;gap:7px;margin:3px 0}.line>*{min-width:0;overflow-wrap:anywhere}.line strong{text-align:left}table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:.85rem}th,td{border-bottom:1px dashed #888;padding:4px 2px;text-align:center;overflow-wrap:anywhere}td:first-child{text-align:right;width:40%}small{display:block}.cancelled{border:1px solid #222;padding:5px;margin:5px 0;text-align:center;font-weight:900}.footer{text-align:center;border-top:1px dashed #888;margin-top:8px;padding-top:4px;font-size:.8rem}
    @media print{body{margin:0;padding:${settings.receipt_padding_top_px}px ${settings.receipt_padding_right_px}px ${settings.receipt_padding_bottom_px}px ${settings.receipt_padding_left_px}px}.receipt{max-width:100%}tr,.header,.summary{break-inside:avoid}}
  ${thermalReceiptLayoutCss(settings)}
</style></head><body><div class="receipt"><div class="header"><div class="store-main-row">${store.app_logo_url ? `<img class="logo" src="${escapeHtml(store.app_logo_url)}" alt="Logo">` : ''}<div class="store-name">${escapeHtml(store.app_name || 'ERP Store')}</div></div>${store.store_phone ? `<div class="contact" dir="ltr">${escapeHtml(store.store_phone)}</div>` : ''}${store.store_address ? `<div class="contact">${escapeHtml(store.store_address)}</div>` : ''}</div><div class="title">إيصال مرتجع بيع<br>${escapeHtml(ret.code || `RET-${ret.id}`)}</div>${ret.cancelled_at ? `<div class="cancelled">${ret.replacement_return_id ? `تم تعديله إلى RET-${String(ret.replacement_return_id).padStart(5, '0')}` : 'مرتجع ملغي'}${ret.cancel_reason ? `<div>${escapeHtml(ret.cancel_reason)}</div>` : ''}</div>` : ret.is_replacement ? `<div class="cancelled">نسخة معدلة</div>` : ''}<div class="meta">${row('الفاتورة الأصلية', `#${ret.original_sale_id}`)}${row('التاريخ', formatReceiptDate(ret.created_at))}${row('العميل', ret.customer_name || 'عميل نقدي')}${row('الكاشير', ret.cashier_name || '—')}</div><table><colgroup><col style="width:40%"><col style="width:14%"><col style="width:23%"><col style="width:23%"></colgroup><thead><tr><th>الصنف</th><th>كمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><div class="summary">${amount('قبل خصم المنتج', Number(ret.list_sub_total ?? ret.sub_total ?? 0))}${Number(ret.product_discount_value || 0) > 0 ? amount('خصم المنتج', Number(ret.product_discount_value)) : ''}${Number(ret.loyalty_discount_value || 0) > 0 ? amount('خصم الولاء', Number(ret.loyalty_discount_value)) : ''}${amount('قيمة المرتجع', Number(ret.refund_amount || 0))}${amount('تخفيض المديونية', Number(ret.debt_reduction_amount || 0))}${amount('المبلغ المردود', Number(ret.cash_refund_amount || 0))}${row('طريقة التسوية', getPaymentMethodShortLabel(ret.payment_method))}${ret.return_reason || ret.reason ? row('السبب', ret.return_reason || ret.reason) : ''}</div><div class="footer">${escapeHtml(ENGINEER_FOOTER)}</div></div></body></html>`;
}

export async function printSaleReturnReceiptHtml(
  originalSaleId: number,
  returnId: number,
) {
  const [history, store, settings] = await Promise.all([
    window.api.getSaleReturnHistory(originalSaleId),
    loadReceiptStoreInfo(),
    loadReceiptPrintSettings(),
  ]);
  const ret = history.find((item: any) => Number(item.id) === returnId);
  if (!ret) throw new Error('المرتجع غير موجود');

  const printableReturn = {
    ...ret,
    is_replacement:
      Number(ret.is_replacement || 0) === 1 ||
      history.some(
        (entry: any) => Number(entry.replacement_return_id || 0) === returnId,
      ),
  };
  return printTrackedReceipt({
    kind: 'return',
    id: returnId,
    html: buildSaleReturnReceiptHtml(printableReturn, store, settings),
    silent: settings.receipt_silent_print,
    source: 'history',
    paperWidth: trackedReceiptPaperWidth(settings),
  });
}
