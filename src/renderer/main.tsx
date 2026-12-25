import { usePaymentMethodCatalogSync } from './utils/use-payment-method-settings';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import './styles/globals.css';
import LicenseGate from './components/LicenseGate';

function PaymentCatalogSync() {
  usePaymentMethodCatalogSync();
  return null;
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <PaymentCatalogSync />
    <LicenseGate>
      <RouterProvider router={router} />
    </LicenseGate>
  </React.StrictMode>,
);
