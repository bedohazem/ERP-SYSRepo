import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SupplierTransferFeeField from '../../src/renderer/components/SupplierTransferFeeField';
import { defaultPaymentMethodSettings } from '../../src/shared/payment-method-settings';

function render(value: string, amount = '2000', disabled = false) {
  const settings = defaultPaymentMethodSettings();
  settings.owner_bank.transfer_fee = {
    percent: 0.1,
    fixed: 0,
    min: 0,
    max: null,
  };
  return renderToStaticMarkup(
    createElement(SupplierTransferFeeField, {
      value,
      amount,
      disabled,
      settings,
      method: 'owner_bank',
      inputStyle: {},
      onChange: () => undefined,
    }),
  );
}

describe('supplier transfer fee field presentation', () => {
  it('previews configured fees in automatic mode', () => {
    const html = render('');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('2,002.00');
    expect(html).not.toContain('aria-label="الرسوم الفعلية"');
  });
  it('keeps explicit zero distinct from automatic fees', () => {
    const html = render('0');
    expect(html).toContain('aria-label="الرسوم الفعلية"');
    expect(html).toContain('value="0"');
    expect(html).toContain('2,000.00');
    expect(html).not.toContain('2,002.00');
  });
  it('displays invalid overrides as an error instead of a valid total', () => {
    const html = render('-1');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('إجمالي الخارج من الحساب');
  });
  it('disables all buttons while saving', () => {
    const html = render('3.25', '2000', true);
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toContain('2,003.25');
  });
});
