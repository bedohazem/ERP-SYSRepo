import { useEffect, useSyncExternalStore } from 'react';
import { useAuthStore } from '../store/auth.store';
import {
  defaultPaymentMethodSettings,
  paymentAccountOptions,
  type PaymentMethodCatalog,
} from '../../shared/payment-method-settings';

let snapshot: PaymentMethodCatalog = defaultPaymentMethodSettings();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function readPaymentMethodCatalog() {
  return snapshot;
}
function publish(value: PaymentMethodCatalog) {
  if (JSON.stringify(snapshot) === JSON.stringify(value)) return;
  snapshot = value;
  for (const listener of listeners) listener();
}
export function usePaymentMethodSettings(): PaymentMethodCatalog {
  return useSyncExternalStore(
    subscribe,
    readPaymentMethodCatalog,
    readPaymentMethodCatalog,
  );
}
export function useFinancialAccountOptions() {
  const settings = usePaymentMethodSettings();
  const role = useAuthStore((state) => state.user?.role);
  const cash = paymentAccountOptions(settings, role, 'cash');
  const customer = paymentAccountOptions(settings, role, 'customer');
  return {
    CASH_ACCOUNT_OPTIONS: cash,
    ADMIN_CASH_ACCOUNT_OPTIONS: cash,
    CUSTOMER_PAYMENT_METHOD_OPTIONS: customer,
    ADMIN_CUSTOMER_PAYMENT_METHOD_OPTIONS: customer,
  };
}
export function usePaymentMethodCatalogSync() {
  const userId = useAuthStore((state) => state.user?.id);
  useEffect(() => {
    publish(defaultPaymentMethodSettings());
    if (!userId) return;
    let active = true,
      version = 0;
    function refresh() {
      const current = ++version;
      void window.api
        .getPaymentMethodCatalog()
        .then((value) => {
          if (active && current === version) publish(value);
        })
        .catch((error) => console.error('Payment method catalog:', error));
    }
    const unsubscribe = window.api.onPaymentMethodSettingsChanged(refresh);
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('focus', refresh);
    };
  }, [userId]);
}
