import { useEffect, useState } from 'react';
import type {
  ReceiptTarget,
  ReceiptPrintSummary,
} from '../../shared/tracked-receipt-print';

export function receiptPrintKey(target: ReceiptTarget) {
  return target.kind + ':' + target.id;
}

// One IPC call per page, not one IPC call per row. Refresh on all print outcomes.
export function useReceiptPrintCounts(targets: ReceiptTarget[]) {
  const key = JSON.stringify([
    ...new Map(
      targets
        .filter((t) => Number.isSafeInteger(t.id) && t.id > 0)
        .map((t) => [receiptPrintKey(t), t]),
    ).values(),
  ]);
  const [counts, setCounts] = useState<Record<string, ReceiptPrintSummary>>({});
  useEffect(() => {
    const requested = JSON.parse(key) as ReceiptTarget[];
    let disposed = false;
    let sequence = 0;
    async function refresh() {
      const token = ++sequence;
      if (!requested.length) return;
      try {
        const rows = await window.api.getReceiptPrintCounts(requested);
        if (disposed || token !== sequence) return;
        setCounts((current) => ({
          ...current,
          ...Object.fromEntries(rows.map((r) => [receiptPrintKey(r), r])),
        }));
      } catch (error) {
        if (disposed || token !== sequence) return;
        console.error('Failed to refresh receipt print counts:', error);
        setCounts((current) => {
          const next = { ...current };
          for (const target of requested) delete next[receiptPrintKey(target)];
          return next;
        });
      }
    }
    void refresh();
    window.addEventListener('erp:receipt-print-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('erp:receipt-print-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [key]);
  return counts;
}
