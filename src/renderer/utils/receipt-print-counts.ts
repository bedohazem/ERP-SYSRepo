import { useEffect, useState } from 'react';
import type {
  ReceiptTarget,
  ReceiptPrintSummary,
} from '../../shared/tracked-receipt-print';

export function receiptPrintKey(target: ReceiptTarget) {
  return target.kind + ':' + target.id;
}

const EMPTY_COUNTS: Record<string, ReceiptPrintSummary> = {};

export function useReceiptPrintCounts(targets: ReceiptTarget[]) {
  const key = JSON.stringify(
    [
      ...new Map(
        targets
          .filter((t) => Number.isSafeInteger(t.id) && t.id > 0)
          .map((t) => [receiptPrintKey(t), { kind: t.kind, id: t.id }]),
      ).values(),
    ].sort((a, b) => receiptPrintKey(a).localeCompare(receiptPrintKey(b))),
  );
  const [snapshot, setSnapshot] = useState({ key: '', counts: EMPTY_COUNTS });
  useEffect(() => {
    const requested = JSON.parse(key) as ReceiptTarget[];
    if (!requested.length) {
      setSnapshot({ key, counts: EMPTY_COUNTS });
      return;
    }
    const requestedKeys = new Set(requested.map(receiptPrintKey));
    let disposed = false;
    let inFlight = false;
    let queued = false;
    async function refresh() {
      if (disposed) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      try {
        const rows = await window.api.getReceiptPrintCounts(requested);
        if (!disposed && !queued) {
          setSnapshot({
            key,
            counts: Object.fromEntries(
              rows.map((r) => [receiptPrintKey(r), r]),
            ),
          });
        }
      } catch (error) {
        if (!disposed && !queued) {
          console.error('Failed to refresh receipt print counts:', error);
          setSnapshot({ key, counts: EMPTY_COUNTS });
        }
      } finally {
        inFlight = false;
        if (queued && !disposed) {
          queued = false;
          void refresh();
        }
      }
    }
    function onPrintChanged(event: Event) {
      const target = (event as CustomEvent<ReceiptTarget | undefined>).detail;
      if (!target || requestedKeys.has(receiptPrintKey(target))) void refresh();
    }
    void refresh();
    window.addEventListener('erp:receipt-print-changed', onPrintChanged);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('erp:receipt-print-changed', onPrintChanged);
      window.removeEventListener('focus', refresh);
    };
  }, [key]);
  return snapshot.key === key ? snapshot.counts : EMPTY_COUNTS;
}
