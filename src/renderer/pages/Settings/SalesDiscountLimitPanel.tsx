import { useEffect, useState } from 'react';
import {
  DEFAULT_SALES_DISCOUNT_LIMIT,
  isDiscountPercent,
} from '../../../shared/sales-discount-limit';

export default function SalesDiscountLimitPanel() {
  const [enabled, setEnabled] = useState(DEFAULT_SALES_DISCOUNT_LIMIT.enabled);
  const [percent, setPercent] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    let active = true;

    window.api
      .getSalesDiscountLimit()
      .then((limit) => {
        if (!active) return;
        setEnabled(limit.enabled);
        setPercent(String(limit.max_percent));
        setReady(true);
      })
      .catch(() => {
        if (active) setMessage({ ok: false, text: 'تعذر تحميل حد الخصم' });
      });

    return () => {
      active = false;
    };
  }, []);

  async function save() {
    const value = Number(percent);

    if (!percent.trim() || !isDiscountPercent(value)) {
      setMessage({ ok: false, text: 'اكتب نسبة من 0 إلى 100' });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const saved = await window.api.saveSalesDiscountLimit({
        enabled,
        max_percent: value,
      });

      setEnabled(saved.enabled);
      setPercent(String(saved.max_percent));
      setMessage({ ok: true, text: 'تم حفظ حد خصم الكاشير' });
    } catch (error) {
      setMessage({
        ok: false,
        text: error instanceof Error ? error.message : 'تعذر حفظ حد الخصم',
      });
    } finally {
      setSaving(false);
    }
  }

  const disabled = !ready || saving;

  return (
    <div
      className="glass-card settings-tab-panel"
      style={{
        borderRadius: '24px',
        padding: '24px',
        display: 'grid',
        gap: '20px',
        direction: 'rtl',
      }}
    >
      <div>
        <h2 style={{ margin: '0 0 8px' }}>حد خصم الكاشير</h2>
        <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
          أكبر خصم يقدر الكاشير يعمله لوحده في البيع والاستبدال. اللي فوقه يحتاج
          اسم مستخدم وكلمة مرور مدير. العروض وأسعار الخصم المسجلة على المنتج
          ونقاط الولاء مش محسوبة من الحد.
        </p>
      </div>

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          fontWeight: 800,
        }}
      >
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        تفعيل حد الخصم
      </label>

      <label style={{ display: 'grid', gap: '8px', fontWeight: 800 }}>
        أقصى نسبة خصم من غير موافقة (%)
        <input
          type="number"
          min={0}
          max={100}
          value={percent}
          disabled={disabled || !enabled}
          onChange={(event) => setPercent(event.target.value)}
          style={{
            width: '160px',
            height: '44px',
            borderRadius: '10px',
            border: '1px solid rgba(148,163,184,0.30)',
            background: 'rgba(255,255,255,0.05)',
            color: 'inherit',
            padding: '0 12px',
            opacity: enabled ? 1 : 0.55,
          }}
        />
      </label>

      {!enabled && (
        <div style={{ color: '#f59e0b', fontWeight: 800 }}>
          الحد متوقف: الكاشير يقدر يعمل أي خصم من غير موافقة.
        </div>
      )}

      {message && (
        <div
          role="status"
          style={{ color: message.ok ? '#22c55e' : '#ef4444', fontWeight: 800 }}
        >
          {message.text}
        </div>
      )}

      <div>
        <button
          type="button"
          onClick={() => void save()}
          disabled={disabled}
          style={{
            height: '44px',
            padding: '0 20px',
            borderRadius: '12px',
            border: 'none',
            background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',
            color: '#fff',
            fontWeight: 800,
            opacity: disabled ? 0.6 : 1,
            cursor: disabled ? 'not-allowed' : 'pointer',
          }}
        >
          {saving ? 'جاري الحفظ...' : 'حفظ حد الخصم'}
        </button>
      </div>
    </div>
  );
}
