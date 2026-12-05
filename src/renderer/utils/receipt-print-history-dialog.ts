import {
  RECEIPT_KIND_LABELS,
  type ReceiptTarget,
  type ReceiptPrintHistory,
  type ReceiptPrintHistoryRow,
} from '../../shared/tracked-receipt-print';

let active = false;
const statuses = {
  success: 'تم الإرسال',
  failed: 'فشل الإرسال',
  pending: 'غير مؤكدة',
} as const;
function dateLabel(value: string) {
  const date = new Date(
    value.includes('T') ? value : value.replace(' ', 'T') + 'Z',
  );
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('ar-EG', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
}
function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function field(label: string, value: string) {
  const el = node('div', 'rh-field');
  el.append(node('span', 'rh-muted', label), node('strong', '', value));
  return el;
}
function historyCard(row: ReceiptPrintHistoryRow) {
  const card = node('article', 'rh-record');
  const head = node('div', 'rh-record-head');
  const copy =
    row.copyNumber == null
      ? 'رقم غير مسجل'
      : row.legacy
        ? 'طبعة سابقة #' + row.copyNumber
        : row.copyNumber === 1
          ? 'النسخة الأصلية'
          : 'نسخة: ' + row.copyNumber;
  head.append(
    node('strong', '', copy),
    node('span', 'rh-status rh-' + row.status, statuses[row.status]),
  );
  const fields = node('div', 'rh-fields');
  fields.append(
    field(
      'المستخدم',
      [row.userName, row.username && '(' + row.username + ')']
        .filter(Boolean)
        .join(' ') || '—',
    ),
    field('وقت التسجيل', dateLabel(row.createdAt)),
    field('الطابعة', row.printerName || 'غير مسجلة'),
    field(
      'الطريقة',
      row.method === 'silent'
        ? 'طباعة صامتة'
        : row.method === 'dialog'
          ? 'من نافذة الطباعة'
          : 'غير مسجلة',
    ),
    field(
      'المصدر',
      row.source === 'sale'
        ? 'شاشة البيع'
        : row.source === 'shift_close'
          ? 'شاشة إغلاق الشفت'
          : row.source === 'history'
            ? 'السجل'
            : 'غير مسجل',
    ),
  );
  card.append(head, fields);
  if (row.legacy)
    card.append(
      node(
        'div',
        'rh-muted',
        'طبعة قديمة: الترتيب مستنتج من السجل، وليس رقمًا مطبوعًا مؤكدًا.',
      ),
    );
  return card;
}

export async function showReceiptPrintHistory(
  target: ReceiptTarget,
): Promise<void> {
  if (active) return;
  active = true;
  const dialog = document.createElement('dialog');
  dialog.className = 'erp-receipt-history';
  dialog.dir = 'rtl';
  dialog.setAttribute('aria-label', 'سجل طباعة الإيصال');
  if (document.documentElement.getAttribute('data-theme') === 'light')
    dialog.classList.add('rh-light');
  dialog.innerHTML = `
    <style>
      .erp-receipt-history{--rh-bg:#111827;--rh-panel:#1e293b;--rh-fg:#f8fafc;--rh-muted:#a8b6cc;--rh-border:#334155;box-sizing:border-box;width:min(900px,calc(100vw - 24px));max-height:calc(100vh - 24px);padding:0;border:1px solid var(--rh-border);border-radius:18px;background:var(--rh-bg);color:var(--rh-fg);font:14px Arial,Tahoma,sans-serif;box-shadow:0 24px 80px #0007;overflow:auto}
      .erp-receipt-history.rh-light{--rh-bg:#fff;--rh-panel:#f5f7fb;--rh-fg:#172033;--rh-muted:#475569;--rh-border:#cbd5e1}
      .erp-receipt-history::backdrop{background:#020617b8}
      .erp-receipt-history *{box-sizing:border-box;min-width:0;overflow-wrap:anywhere}
      .erp-receipt-history .rh-head,.erp-receipt-history .rh-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:16px 20px}
      .erp-receipt-history .rh-head{border-bottom:1px solid var(--rh-border)}
      .erp-receipt-history h2{font-size:20px;margin:0 0 5px}
      .erp-receipt-history .rh-muted{color:var(--rh-muted);font-size:12px;line-height:1.6}
      .erp-receipt-history .rh-body{padding:16px 20px;display:grid;gap:12px}
      .erp-receipt-history .rh-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:9px}
      .erp-receipt-history .rh-stat,.erp-receipt-history .rh-record{border:1px solid var(--rh-border);border-radius:12px;background:var(--rh-panel);padding:12px}
      .erp-receipt-history .rh-stat strong{display:block;font-size:25px;margin-top:5px;font-variant-numeric:tabular-nums}
      .erp-receipt-history .rh-list{display:grid;gap:9px}
      .erp-receipt-history .rh-record-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
      .erp-receipt-history .rh-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr));gap:10px}
      .erp-receipt-history .rh-field{display:grid;gap:3px;align-content:start}
      .erp-receipt-history .rh-field strong{font-size:13px;line-height:1.5}
      .erp-receipt-history .rh-status{border-radius:999px;padding:5px 10px;font-size:12px;font-weight:800}
      .erp-receipt-history .rh-success{background:#14532d;color:#dcfce7}
      .erp-receipt-history .rh-failed{background:#7f1d1d;color:#fee2e2}
      .erp-receipt-history .rh-pending{background:#78350f;color:#fef3c7}
      .erp-receipt-history .rh-footer{border-top:1px solid var(--rh-border)}
      .erp-receipt-history button{border:1px solid var(--rh-border);border-radius:9px;background:var(--rh-panel);color:var(--rh-fg);padding:9px 13px;font:inherit;font-weight:700;cursor:pointer}
      .erp-receipt-history button:disabled{opacity:.45;cursor:not-allowed}
      .erp-receipt-history .rh-pages{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      @media(max-width:560px){.erp-receipt-history .rh-head,.erp-receipt-history .rh-body,.erp-receipt-history .rh-footer{padding:12px}.erp-receipt-history h2{font-size:17px}.erp-receipt-history .rh-fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr))}}
    </style>
    <div class="rh-head"><div><h2 id="rh-title"></h2><div class="rh-muted">متابعة النسخ ومحاولات الطباعة</div></div><button type="button" id="rh-close" aria-label="إغلاق">إغلاق</button></div>
    <div class="rh-body"><div class="rh-stats" id="rh-stats"></div><div class="rh-muted" id="rh-note"></div><div role="status" id="rh-status"></div><div class="rh-list" id="rh-list"></div></div>
    <div class="rh-footer"><div class="rh-pages"><button type="button" id="rh-prev">السابق</button><span id="rh-page"></span><button type="button" id="rh-next">التالي</button></div><button type="button" id="rh-refresh">تحديث السجل</button></div>`;
  const get = <T extends HTMLElement>(id: string) =>
    dialog.querySelector<T>('#' + id)!;
  const prev = get<HTMLButtonElement>('rh-prev');
  const next = get<HTMLButtonElement>('rh-next');
  const refresh = get<HTMLButtonElement>('rh-refresh');
  const status = get('rh-status');
  let page = 1,
    totalPages = 1,
    closed = false,
    token = 0;
  get('rh-title').textContent =
    'سجل طباعة ' + RECEIPT_KIND_LABELS[target.kind] + ' #' + target.id;
  function render(data: ReceiptPrintHistory) {
    page = data.page;
    totalPages = data.totalPages;
    const s = data.summary;
    const stats = get('rh-stats');
    stats.replaceChildren();
    for (const [label, value] of [
      ['النسخ المرسلة', s.successful],
      ['المحاولات الفاشلة', s.failed],
      ['غير مؤكدة', s.pending],
      ['رقم النسخة التالية', s.nextCopy],
    ] as const) {
      const stat = node('div', 'rh-stat');
      stat.append(
        node('span', 'rh-muted', label),
        node('strong', '', String(value)),
      );
      stats.append(stat);
    }
    get('rh-note').textContent =
      'النجاح يعني قبول الإرسال للطابعة وليس تأكيد خروج الورقة. الأرقام غير المؤكدة تظل محجوزة.';
    get('rh-list').replaceChildren(...data.rows.map(historyCard));
    status.textContent = data.rows.length
      ? ''
      : 'لا توجد عمليات طباعة مسجلة لهذا المستند.';
    get('rh-page').textContent = page + ' / ' + totalPages;
  }
  async function load(requestedPage: number) {
    const current = ++token;
    prev.disabled = next.disabled = refresh.disabled = true;
    status.textContent = 'جاري تحميل السجل…';
    try {
      const result = await window.api.getReceiptPrintHistory({
        ...target,
        page: requestedPage,
      });
      if (!closed && current === token) render(result);
    } catch (error) {
      if (!closed && current === token) {
        get('rh-list').replaceChildren();
        get('rh-stats').replaceChildren();
        status.textContent =
          error instanceof Error ? error.message : 'تعذر تحميل السجل';
      }
    } finally {
      if (!closed && current === token) {
        prev.disabled = page <= 1;
        next.disabled = page >= totalPages;
        refresh.disabled = false;
      }
    }
  }
  get<HTMLButtonElement>('rh-close').onclick = () => dialog.close();
  prev.onclick = () => void load(page - 1);
  next.onclick = () => void load(page + 1);
  refresh.onclick = () => void load(page);
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => {
    closed = true;
    active = false;
    dialog.remove();
  });
  document.body.appendChild(dialog);
  try {
    dialog.showModal();
  } catch (error) {
    active = false;
    dialog.remove();
    throw error;
  }
  await load(1);
}
