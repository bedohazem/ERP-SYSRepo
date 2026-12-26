import { useState, type CSSProperties, type FormEvent } from 'react';
import { formatMoney } from '../../shared/money';
import type { DiscountLimitExceededDetails } from '../../shared/sales-discount-limit';

export type AdminCredentials = {
  admin_username: string;
  admin_password: string;
};

const inputStyle: CSSProperties = {
  width: '100%',
  height: '44px',
  borderRadius: '10px',
  border: '1px solid rgba(148,163,184,0.25)',
  background: 'rgba(255,255,255,0.05)',
  color: 'inherit',
  padding: '0 12px',
  outline: 'none',
  boxSizing: 'border-box',
};

const buttonStyle: CSSProperties = {
  height: '42px',
  padding: '0 18px',
  borderRadius: '10px',
  border: '1px solid rgba(148,163,184,0.25)',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  fontWeight: 800,
};

/** موافقة مدير على خصم أكبر من حد الكاشير. */
export default function DiscountLimitApprovalModal({
  details,
  loading,
  error,
  onClose,
  onApprove,
}: {
  details: DiscountLimitExceededDetails;
  loading: boolean;
  error?: string;
  onClose: () => void;
  onApprove: (credentials: AdminCredentials) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const disabled = loading || !username.trim() || !password;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    onApprove({ admin_username: username.trim(), admin_password: password });
  }

  return (
    <div
      className="theme-modal-overlay invoice-dialog-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        display: 'grid',
        placeItems: 'center',
        padding: '20px',
        background: 'rgba(2,6,23,0.72)',
      }}
    >
      <form
        className="theme-modal-card invoice-dialog"
        role="dialog"
        aria-label="موافقة مدير على الخصم"
        onSubmit={submit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !loading) onClose();
        }}
        style={{
          width: 'min(440px, calc(100vw - 40px))',
          padding: '22px',
          borderRadius: '18px',
          display: 'grid',
          gap: '16px',
          direction: 'rtl',
          background: '#111827',
          border: '1px solid rgba(255,255,255,0.12)',
          color: '#f8fafc',
        }}
      >
        <div>
          <h3 style={{ margin: 0 }}>الخصم محتاج موافقة مدير</h3>
          <p style={{ margin: '8px 0 0', color: '#94a3b8', lineHeight: 1.8 }}>
            الخصم {formatMoney(details.requested_discount)} (
            {details.requested_percent}%)، والمسموح للكاشير لوحده{' '}
            {formatMoney(details.allowed_discount)} ({details.allowed_percent}
            %).
          </p>
        </div>

        <label style={{ display: 'grid', gap: '7px', fontWeight: 800 }}>
          اسم مستخدم المدير
          <input
            autoFocus
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            style={inputStyle}
          />
        </label>

        <label style={{ display: 'grid', gap: '7px', fontWeight: 800 }}>
          كلمة مرور المدير
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="off"
            style={inputStyle}
          />
        </label>

        {error && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: 'rgba(239,68,68,0.10)',
              border: '1px solid rgba(239,68,68,0.28)',
              color: '#fca5a5',
              fontWeight: 800,
            }}
          >
            {error}
          </div>
        )}

        <div
          style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            style={buttonStyle}
          >
            رجوع
          </button>
          <button
            type="submit"
            disabled={disabled}
            style={{
              ...buttonStyle,
              border: 'none',
              background: 'linear-gradient(135deg, #6d5dfc, #7c3aed)',
              color: '#fff',
              opacity: disabled ? 0.55 : 1,
              cursor: disabled ? 'not-allowed' : 'pointer',
            }}
          >
            {loading ? 'جاري التحقق...' : 'موافقة وحفظ'}
          </button>
        </div>
      </form>
    </div>
  );
}
