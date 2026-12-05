import {
  MAX_RECEIPT_COPIES,
  RECEIPT_KIND_LABELS,
  stampTrackedReceipt,
  type ReceiptTarget,
  type ReceiptPrintOptions,
  type ReceiptPrintResult,
} from '../../shared/tracked-receipt-print';

type Request = ReceiptTarget & {
  html: string;
  silent: boolean;
  source?: 'sale' | 'history' | 'shift_close';
  paperWidth: number;
};
let active = false;
const canceled = (): ReceiptPrintResult => ({
  ok: false,
  canceled: true,
  printed: 0,
  requested: 0,
});

function showReceiptDialog(
  request: Request,
  options: ReceiptPrintOptions,
): Promise<ReceiptPrintResult> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'erp-tracked-receipt-dialog';
    dialog.dir = 'rtl';
    dialog.setAttribute('aria-label', 'طباعة الإيصال');
    dialog.innerHTML = `
      <style>
        .erp-tracked-receipt-dialog{box-sizing:border-box;width:min(760px,calc(100vw - 28px));max-height:calc(100vh - 30px);padding:0;border:1px solid #475569;border-radius:18px;background:#172033;color:#f8fafc;font:14px Arial,Tahoma,sans-serif;box-shadow:0 24px 80px #0008;overflow:auto}
        .erp-tracked-receipt-dialog::backdrop{background:#020617b8}
        .erp-tracked-receipt-dialog *{box-sizing:border-box}
        .erp-tracked-receipt-dialog .rp-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 22px;border-bottom:1px solid #334155}
        .erp-tracked-receipt-dialog .rp-head h2{margin:0 0 5px;font-size:20px}
        .erp-tracked-receipt-dialog .rp-muted{color:#cbd5e1;font-size:12px;line-height:1.6}
        .erp-tracked-receipt-dialog .rp-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;padding:18px}
        .erp-tracked-receipt-dialog .rp-controls{display:flex;flex-direction:column;gap:15px;min-width:0}
        .erp-tracked-receipt-dialog label{display:block;font-weight:700;margin-bottom:7px}
        .erp-tracked-receipt-dialog select,.erp-tracked-receipt-dialog input{width:100%;padding:11px;color:#f8fafc;background:#0f172a;border:1px solid #475569;border-radius:9px;font:inherit}
        .erp-tracked-receipt-dialog input{text-align:center;font-size:20px;font-weight:800;min-width:0;appearance:textfield}
        .erp-tracked-receipt-dialog input::-webkit-inner-spin-button{appearance:none}
        .erp-tracked-receipt-dialog .rp-step{display:grid;grid-template-columns:42px 1fr 42px;gap:8px}
        .erp-tracked-receipt-dialog button{border:1px solid #475569;border-radius:9px;background:#273449;color:#fff;padding:10px 14px;font:inherit;font-weight:700;cursor:pointer}
        .erp-tracked-receipt-dialog button:disabled{opacity:.45;cursor:not-allowed}
        .erp-tracked-receipt-dialog .rp-primary{background:#6d5dfc;border-color:#6d5dfc;min-width:130px}
        .erp-tracked-receipt-dialog .rp-info{padding:12px;border:1px solid #475569;border-radius:12px;background:#0f172a;line-height:1.7}
        .erp-tracked-receipt-dialog .rp-preview{min-width:0;border-radius:12px;background:#dfe3e8;padding:10px;overflow:auto;direction:ltr;display:flex;justify-content:center;align-items:flex-start}
        .erp-tracked-receipt-dialog iframe{border:0;background:#fff;height:390px;flex-shrink:0;box-shadow:0 3px 10px #0002}
        .erp-tracked-receipt-dialog .rp-footer{display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:14px 18px;border-top:1px solid #334155}
        @media(max-width:620px){.erp-tracked-receipt-dialog .rp-body{grid-template-columns:1fr}.erp-tracked-receipt-dialog iframe{height:240px}}
      </style>
      <div class="rp-head"><div><h2 id="rp-title">طباعة الإيصال</h2><div class="rp-muted">اختيار الطابعة وعدد النسخ</div></div><button type="button" id="rp-close" aria-label="إغلاق">✕</button></div>
      <div class="rp-body">
        <div class="rp-controls">
          <div><label for="rp-printer">الطابعة</label><select id="rp-printer"></select></div>
          <div><label for="rp-copies">عدد النسخ</label><div class="rp-step"><button type="button" id="rp-minus" aria-label="تقليل عدد النسخ">−</button><input id="rp-copies" type="number" min="1" max="20" step="1" value="1"/><button type="button" id="rp-plus" aria-label="زيادة عدد النسخ">+</button></div></div>
          <div class="rp-info"><strong id="rp-range"></strong><div class="rp-muted" id="rp-summary"></div></div>
          <div class="rp-muted" role="status" id="rp-status">تُسجل كل نسخة مرسلة بنجاح بشكل مستقل. المعاينة للنسخة التالية.</div>
        </div>
        <div class="rp-preview"><iframe title="معاينة الإيصال" sandbox="" referrerpolicy="no-referrer"></iframe></div>
      </div>
      <div class="rp-footer"><button type="button" id="rp-cancel">إلغاء</button><button type="button" class="rp-primary" id="rp-print">طباعة</button></div>`;
    const get = <T extends HTMLElement>(id: string) =>
      dialog.querySelector<T>(`#${id}`)!;
    const printer = get<HTMLSelectElement>('rp-printer');
    const copies = get<HTMLInputElement>('rp-copies');
    const send = get<HTMLButtonElement>('rp-print');
    const minus = get<HTMLButtonElement>('rp-minus');
    const plus = get<HTMLButtonElement>('rp-plus');
    const close = get<HTMLButtonElement>('rp-close');
    const cancel = get<HTMLButtonElement>('rp-cancel');
    const status = get<HTMLDivElement>('rp-status');
    const frame = dialog.querySelector<HTMLIFrameElement>('iframe')!;
    let busy = false;
    let settled = false;
    get('rp-title').textContent =
      `${RECEIPT_KIND_LABELS[request.kind]} #${request.id}`;
    for (const p of options.printers) {
      const option = new Option(
        `${p.displayName}${p.isDefault ? ' — الافتراضية' : ''}`,
        p.name,
      );
      printer.add(option);
      if (p.isDefault) printer.value = p.name;
    }
    const readCount = () => Number(copies.value);
    function update() {
      const count = readCount();
      const valid =
        Number.isInteger(count) && count >= 1 && count <= MAX_RECEIPT_COPIES;
      const last = options.nextCopy + (valid ? count - 1 : 0);
      get('rp-range').textContent = valid
        ? count === 1
          ? last === 1
            ? 'النسخة الأصلية'
            : `نسخة: ${last}`
          : `النسخ من ${options.nextCopy} إلى ${last}`
        : 'أدخل عدد نسخ صحيح';
      get('rp-summary').textContent = valid
        ? `عدد الأوراق المطلوبة: ${count}`
        : `الحد المسموح: ${MAX_RECEIPT_COPIES}`;
      send.textContent = busy
        ? 'جاري الإرسال…'
        : valid
          ? `طباعة (${count})`
          : 'طباعة';
      send.disabled = busy || !valid || !printer.value;
      minus.disabled = busy || (valid && count <= 1);
      plus.disabled = busy || (valid && count >= MAX_RECEIPT_COPIES);
    }
    function finish(result: ReceiptPrintResult) {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    }
    function dismiss() {
      if (!busy) finish(canceled());
    }
    close.onclick = dismiss;
    cancel.onclick = dismiss;
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener('close', () => {
      if (!busy && !settled) finish(canceled());
    });
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    copies.oninput = update;
    printer.onchange = update;
    minus.onclick = () => {
      copies.value = String(Math.max(1, (readCount() || 1) - 1));
      update();
    };
    plus.onclick = () => {
      copies.value = String(
        Math.min(MAX_RECEIPT_COPIES, (readCount() || 0) + 1),
      );
      update();
    };
    send.onclick = async () => {
      const count = readCount();
      if (busy || send.disabled) return;
      busy = true;
      for (const control of [printer, copies, close, cancel])
        control.disabled = true;
      status.textContent =
        'جاري إرسال النسخ بالترتيب، يرجى عدم إغلاق البرنامج.';
      update();
      try {
        finish(
          await window.api.printReceiptCopies({
            kind: request.kind,
            id: request.id,
            html: request.html,
            copies: count,
            printerName: printer.value,
            interactive: true,
            source: request.source,
          }),
        );
      } catch (error) {
        finish({
          ok: false,
          printed: 0,
          requested: count,
          message:
            error instanceof Error
              ? error.message
              : 'تعذر تأكيد نتيجة الطباعة؛ راجع السجل',
        });
      }
    };
    if (!options.printers.length)
      status.textContent = 'لا توجد طابعات متاحة. تحقق من تعريف الطابعة.';
    update();
    frame.style.width = `${request.paperWidth}px`;
    const preview = stampTrackedReceipt(request.html, options.nextCopy)
      .replace(/@media\s+print\b/g, '@media all')
      .replace(
        /<head>/i,
        `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: file: https:; object-src 'none'; base-uri 'none'; form-action 'none'">`,
      );
    document.body.appendChild(dialog);
    try {
      dialog.showModal();
    } catch (error) {
      dialog.remove();
      throw error;
    }
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        if (frame.isConnected) frame.srcdoc = preview;
      }),
    );
    if (options.printers.length) printer.focus();
  });
}

export function trackedReceiptPaperWidth(settings: {
  receipt_paper_size: string;
  receipt_width_px: number;
  receipt_padding_left_px: number;
  receipt_padding_right_px: number;
}) {
  return settings.receipt_paper_size === '80mm'
    ? 302
    : settings.receipt_paper_size === '58mm'
      ? 219
      : settings.receipt_width_px +
        settings.receipt_padding_left_px +
        settings.receipt_padding_right_px;
}

export async function printTrackedReceipt(
  request: Request,
): Promise<ReceiptPrintResult> {
  if (active)
    return {
      ok: false,
      printed: 0,
      requested: 0,
      message: 'هناك نافذة طباعة مفتوحة بالفعل',
    };
  active = true;
  try {
    if (request.silent)
      return await window.api.printReceiptCopies({
        kind: request.kind,
        id: request.id,
        html: request.html,
        copies: 1,
        interactive: false,
        source: request.source,
      });
    const options = await window.api.getReceiptPrintOptions({
      kind: request.kind,
      id: request.id,
    });
    return await showReceiptDialog(request, options);
  } catch (error) {
    return {
      ok: false,
      printed: 0,
      requested: 0,
      message: error instanceof Error ? error.message : 'تعذر فتح الطباعة',
    };
  } finally {
    active = false;
    window.dispatchEvent(
      new CustomEvent('erp:receipt-print-changed', {
        detail: { kind: request.kind, id: request.id },
      }),
    );
  }
}
