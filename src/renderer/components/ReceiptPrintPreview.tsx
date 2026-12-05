import { useEffect, useRef, useState } from 'react';

import {
  buildReceiptQrDataUrl,
  type ReceiptPrintSettings,
  type StoreReceiptInfo,
} from '../utils/receiptPrint';

import {
  buildReceiptPreviewHtml,
  buildReceiptTestHtml,
  getReceiptPreviewPageWidth,
  isValidReceiptPreviewSettings,
  RECEIPT_PREVIEW_TYPES,
  type ReceiptPreviewType,
} from '../utils/receipt-print-preview';

type Props = {
  settings: ReceiptPrintSettings;
  storeInfo: StoreReceiptInfo;
};

export default function ReceiptPrintPreview({ settings, storeInfo }: Props) {
  const [type, setType] = useState<ReceiptPreviewType>('sale');

  const [qr, setQr] = useState<{
    key: string;
    url: string;
  }>({
    key: '',
    url: '',
  });

  const [printing, setPrinting] = useState(false);

  const printLock = useRef(false);

  const previewFrameRef = useRef<HTMLIFrameElement>(null);

  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const qrEnabled = Boolean(storeInfo.store_qr_enabled);
  const qrUrl = storeInfo.store_qr_primary_url || '';
  const qrKey = String(qrEnabled) + ':' + qrUrl;

  useEffect(() => {
    let cancelled = false;

    void buildReceiptQrDataUrl({
      store_qr_enabled: qrEnabled,
      store_qr_primary_url: qrUrl,
    }).then((url) => {
      if (!cancelled) {
        setQr({
          key: String(qrEnabled) + ':' + qrUrl,
          url,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [qrEnabled, qrUrl]);

  const valid = isValidReceiptPreviewSettings(settings);

  const qrDataUrl = qr.key === qrKey ? qr.url : '';

  const qrReady = type === 'shift' || !qrEnabled || !qrUrl || qr.key === qrKey;

  const paperWidth = valid ? getReceiptPreviewPageWidth(settings) : 245;

  const requestedWidth =
    settings.receipt_width_px +
    settings.receipt_padding_left_px +
    settings.receipt_padding_right_px;

  const exceedsPaper =
    valid &&
    settings.receipt_paper_size !== 'custom' &&
    requestedWidth > paperWidth;

  const previewHtml = valid
    ? buildReceiptPreviewHtml(type, settings, storeInfo, qrDataUrl)
    : '';

  useEffect(() => {
    if (!valid || !previewHtml) {
      return;
    }

    let secondFrame = 0;

    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const frame = previewFrameRef.current;

        if (frame && frame.isConnected) {
          frame.srcdoc = previewHtml;
        }
      });
    });

    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, [valid, previewHtml]);

  async function printTest() {
    if (!valid || !qrReady || printLock.current) {
      return;
    }

    printLock.current = true;
    setPrinting(true);
    setMessage(null);

    try {
      const html = buildReceiptTestHtml(type, settings, storeInfo, qrDataUrl);

      const result = settings.receipt_silent_print
        ? await window.api.printHtmlSilent({
            html,
          })
        : await window.api.printHtmlWithDialog({
            html,
            previewWidth: 440,
            previewHeight: 800,
          });

      if ('canceled' in result && result.canceled) {
        return;
      }

      if (!result.ok) {
        setMessage({
          type: 'error',
          text: result.message || 'تعذر إرسال النسخة التجريبية للطابعة',
        });
        return;
      }

      setMessage({
        type: 'success',
        text: 'تم إرسال النسخة التجريبية للطابعة',
      });
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'تعذر تنفيذ الطباعة التجريبية',
      });
    } finally {
      printLock.current = false;
      setPrinting(false);
    }
  }

  return (
    <section
      style={{
        display: 'grid',
        gap: '14px',
        minWidth: 0,
        border: '1px solid currentColor',
        borderRadius: '14px',
        padding: '14px',
      }}
    >
      <div>
        <h3 style={{ margin: '0 0 6px' }}>معاينة الطباعة</h3>

        <p
          style={{
            margin: 0,
            opacity: 0.8,
            lineHeight: 1.7,
            fontSize: '13px',
          }}
        >
          المعاينة تتحدث مع تغيير الإعدادات، قبل الحفظ. البيانات تجريبية ولا
          تؤثر على المبيعات أو الشفتات.
        </p>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          alignItems: 'center',
        }}
      >
        {RECEIPT_PREVIEW_TYPES.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={type === option.value}
            disabled={printing}
            onClick={() => {
              setType(option.value);
              setMessage(null);
            }}
            style={{
              background: type === option.value ? '#6d5dfc' : 'transparent',
              color: type === option.value ? '#fff' : 'inherit',
              border: '1px solid #6d5dfc',
              borderRadius: '9px',
              padding: '9px 12px',
              fontWeight: 800,
              cursor: printing ? 'not-allowed' : 'pointer',
            }}
          >
            {option.label}
          </button>
        ))}
      </div>

      {valid ? (
        <>
          <div
            style={{
              display: 'flex',
              gap: '8px 18px',
              flexWrap: 'wrap',
              fontSize: '13px',
              fontWeight: 700,
            }}
          >
            <span>
              الورق:{' '}
              {settings.receipt_paper_size === 'custom'
                ? 'مخصص'
                : settings.receipt_paper_size}
            </span>

            <span>العرض: {settings.receipt_width_px}px</span>

            <span>الخط: {settings.receipt_font_size_px}px</span>
          </div>

          <div
            style={{
              background: '#dfe3e8',
              borderRadius: '10px',
              padding: '14px',
              overflow: 'auto',
              direction: 'ltr',
              minWidth: 0,
            }}
          >
            <iframe
              title="معاينة الريسيت الحراري"
              sandbox=""
              referrerPolicy="no-referrer"
              ref={previewFrameRef}
              style={{
                display: 'block',
                width: paperWidth + 'px',
                height: '520px',
                margin: '0 auto',
                border: 0,
                background: '#fff',
                boxShadow: '0 3px 10px rgba(0,0,0,.13)',
              }}
            />
          </div>

          {exceedsPaper && (
            <div
              role="status"
              style={{
                color: '#b45309',
                background: '#fffbeb',
                border: '1px solid #d97706',
                padding: '10px',
                borderRadius: '8px',
                lineHeight: 1.6,
                fontSize: '13px',
                fontWeight: 700,
              }}
            >
              العرض والهوامش أكبر من عرض الورق المحدد. قلل عرض الفاتورة أو
              الهوامش لتجنب قص المحتوى.
            </div>
          )}

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '10px',
              alignItems: 'center',
            }}
          >
            <button
              type="button"
              disabled={printing || !qrReady}
              onClick={() => void printTest()}
              style={{
                border: 0,
                borderRadius: '10px',
                background: '#6d5dfc',
                color: '#fff',
                padding: '10px 16px',
                fontWeight: 900,
                cursor: printing || !qrReady ? 'not-allowed' : 'pointer',
                opacity: printing || !qrReady ? 0.6 : 1,
              }}
            >
              {printing ? 'جاري الطباعة...' : 'طباعة تجريبية'}
            </button>

            <span
              style={{
                fontSize: '12px',
                opacity: 0.8,
              }}
            >
              {settings.receipt_silent_print
                ? 'طباعة صامتة على الطابعة الافتراضية'
                : 'فتح نافذة الطباعة'}
            </span>
          </div>
        </>
      ) : (
        <div
          role="status"
          style={{
            padding: '14px',
            borderRadius: '10px',
            background: '#fffbeb',
            color: '#92400e',
            lineHeight: 1.8,
          }}
        >
          أدخل عرضًا بين 150 و320px، وحجم خط بين 9 و16px، وهوامش بين 0 و60px.
        </div>
      )}

      {message && (
        <div
          role="status"
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            fontWeight: 800,
            lineHeight: 1.6,
            color: message.type === 'success' ? '#166534' : '#991b1b',
            background: message.type === 'success' ? '#dcfce7' : '#fee2e2',
          }}
        >
          {message.text}
        </div>
      )}
    </section>
  );
}
