import SalesDiscountLimitPanel from './SalesDiscountLimitPanel';
import PaymentMethodSettingsPanel from './PaymentMethodSettingsPanel';
import { formatStoreExecutionTime } from '../../utils/store-time-display';
import { useEffect, useState } from 'react';
import ReceiptPrintPreview from '../../components/ReceiptPrintPreview';
import { updateReceiptPrintField } from '../../utils/receipt-print-preview';

import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth.store';
import { clearAllErpDrafts } from '../../utils/draft-storage';
import {
  SELECTIVE_BACKUP_SECTIONS,
  SELECTIVE_BACKUP_SECTION_LABELS,
  type SelectiveBackupSection,
} from '../../../shared/selective-backup';
import {
  DEFAULT_SESSION_SETTINGS,
  SESSION_IDLE_MINUTES_OPTIONS,
  isSessionIdleMinutes,
  type SessionSettings,
} from '../../../shared/session-settings';

type BarcodeItemPosition =
  | 'top'
  | 'top-left'
  | 'top-right'
  | 'above_barcode'
  | 'below_barcode'
  | 'bottom'
  | 'bottom-left'
  | 'bottom-right'
  | 'hidden';

type BarcodeItemAlign = 'left' | 'center' | 'right';

type BarcodePrintSettings = {
  barcode_label_width_mm: number;
  barcode_label_height_mm: number;
  barcode_copies: number;
  barcode_auto_print_after_save: boolean;

  barcode_content_offset_x_mm: number;
  barcode_content_offset_y_mm: number;
  barcode_store_name_font_size: number;
  barcode_store_name_position: BarcodeItemPosition;
  barcode_store_name_align: BarcodeItemAlign;
  barcode_name_font_size: number;
  barcode_name_position: BarcodeItemPosition;
  barcode_name_align: BarcodeItemAlign;

  barcode_price_font_size: number;
  barcode_price_position: BarcodeItemPosition;
  barcode_price_align: BarcodeItemAlign;

  barcode_size_font_size: number;
  barcode_size_position: BarcodeItemPosition;
  barcode_size_align: BarcodeItemAlign;

  barcode_color_font_size: number;
  barcode_color_position: BarcodeItemPosition;
  barcode_color_align: BarcodeItemAlign;

  barcode_value_font_size: number;
  barcode_value_position: BarcodeItemPosition;
  barcode_value_align: BarcodeItemAlign;

  barcode_svg_height: number;
};

type ReceiptPaperSize = '80mm' | '58mm' | 'custom';

type ReceiptPrintSettings = {
  receipt_silent_print: boolean;
  receipt_paper_size: ReceiptPaperSize;
  receipt_width_px: number;
  receipt_padding_top_px: number;
  receipt_padding_right_px: number;
  receipt_padding_bottom_px: number;
  receipt_padding_left_px: number;
  receipt_font_size_px: number;
};

const defaultReceiptPrintSettings: ReceiptPrintSettings = {
  receipt_silent_print: false,
  receipt_paper_size: '80mm',
  receipt_width_px: 245,
  receipt_padding_top_px: 10,
  receipt_padding_right_px: 11,
  receipt_padding_bottom_px: 10,
  receipt_padding_left_px: 11,
  receipt_font_size_px: 12,
};

const defaultSettings: BarcodePrintSettings = {
  barcode_label_width_mm: 35,
  barcode_label_height_mm: 25,
  barcode_copies: 1,
  barcode_auto_print_after_save: false,

  barcode_content_offset_x_mm: 0,
  barcode_content_offset_y_mm: 0,
  barcode_store_name_font_size: 7,
  barcode_store_name_position: 'top',
  barcode_store_name_align: 'center',
  barcode_name_font_size: 8,
  barcode_name_position: 'top',
  barcode_name_align: 'center',

  barcode_price_font_size: 7,
  barcode_price_position: 'bottom',
  barcode_price_align: 'center',

  barcode_size_font_size: 6,
  barcode_size_position: 'above_barcode',
  barcode_size_align: 'center',

  barcode_color_font_size: 6,
  barcode_color_position: 'above_barcode',
  barcode_color_align: 'center',

  barcode_value_font_size: 7,
  barcode_value_position: 'below_barcode',
  barcode_value_align: 'center',

  barcode_svg_height: 22,
};

type AppLicenseStatus = {
  activated: boolean;
  trial_started_at: string;
  trial_days: number;
  trial_expires_at: string;
  days_left: number;
  expired: boolean;
  blocked?: boolean;
  message?: string;
  device_code?: string;
  app_logo_url: string;
  app_name?: string;
  store_phone?: string;
  store_address?: string;
  store_qr_enabled?: boolean;
  store_qr_title?: string;
  store_qr_primary_url?: string;
  app_theme?: 'dark' | 'light';
};

type CashDrawerPrinter = {
  name: string;
  displayName: string;
  description?: string;
  status?: number;
  isDefault: boolean;
};

type CashDrawerSettings = {
  printer_name: string;
  auto_open_cash_sale: boolean;
};

type SettingsTab =
  | 'store'
  | 'backup'
  | 'loyalty'
  | 'barcode'
  | 'receiptPrint'
  | 'cashDrawer'
  | 'session'
  | 'salesDiscount'
  | 'paymentMethods';

function toggleSelectiveSection(
  current: SelectiveBackupSection[],

  section: SelectiveBackupSection,
) {
  const next = new Set(current);

  if (next.has(section)) {
    next.delete(section);

    if (section === 'catalog_stock') {
      next.delete('promotions');

      next.delete('open_purchase_orders');
    }

    if (section === 'customers') {
      next.delete('customer_open_debts');
    }

    if (section === 'suppliers') {
      next.delete('supplier_open_dues');

      next.delete('open_purchase_orders');
    }
  } else {
    next.add(section);

    if (section === 'promotions') {
      next.add('catalog_stock');
    }

    if (section === 'customer_open_debts') {
      next.add('customers');
    }

    if (section === 'supplier_open_dues') {
      next.add('suppliers');
    }

    if (section === 'open_purchase_orders') {
      next.add('catalog_stock');

      next.add('suppliers');
    }
  }

  return SELECTIVE_BACKUP_SECTIONS.filter((item) => next.has(item));
}

const BACKUP_REASON_LABELS = {
  startup: 'عند تشغيل البرنامج',
  hourly: 'نسخ دوري',
  shutdown: 'عند إغلاق البرنامج',
  manual: 'يدوي',
  update: 'قبل تحديث البرنامج',
  unknown: 'غير محدد',
} as const;

export default function SettingsPage() {
  const [settings, setSettings] =
    useState<BarcodePrintSettings>(defaultSettings);

  const [receiptPrintSettings, setReceiptPrintSettings] =
    useState<ReceiptPrintSettings>(defaultReceiptPrintSettings);

  const [savingReceiptPrint, setSavingReceiptPrint] = useState(false);
  const [sessionSettings, setSessionSettings] = useState<SessionSettings>(
    DEFAULT_SESSION_SETTINGS,
  );

  const [savingSessionSettings, setSavingSessionSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [selectiveSections, setSelectiveSections] = useState<
    SelectiveBackupSection[]
  >(['catalog_stock']);

  const [selectiveBackupLoading, setSelectiveBackupLoading] = useState(false);
  const [selectiveResetLoading, setSelectiveResetLoading] = useState(false);
  const [selectiveChooseLoading, setSelectiveChooseLoading] = useState(false);

  const [selectiveRestoreLoading, setSelectiveRestoreLoading] = useState(false);

  const [selectiveRestoreSections, setSelectiveRestoreSections] = useState<
    SelectiveBackupSection[]
  >([]);

  const [selectiveRestorePreview, setSelectiveRestorePreview] = useState<{
    file_name: string;

    manifest: {
      created_at: string;

      app_version: string;

      sections: SelectiveBackupSection[];

      counts: Partial<Record<SelectiveBackupSection, number>>;
    };
  } | null>(null);
  const [showDeactivateModal, setShowDeactivateModal] = useState(false);

  const [licenseStatus, setLicenseStatus] = useState<AppLicenseStatus | null>(
    null,
  );
  const [activationCode, setActivationCode] = useState('');
  const [appLogoUrl, setAppLogoUrl] = useState('');
  const [savingActivation, setSavingActivation] = useState(false);
  const [savingLogo, setSavingLogo] = useState(false);

  const [deactivatingApp, setDeactivatingApp] = useState(false);
  const [confirmDeactivateApp, setConfirmDeactivateApp] = useState(false);

  const [activeTab, setActiveTab] = useState<SettingsTab>('store');

  const [appName, setAppName] = useState('ERP Store');
  const [savingAppName, setSavingAppName] = useState(false);
  const [storePhone, setStorePhone] = useState('');
  const [storeAddress, setStoreAddress] = useState('');

  const [storeQrEnabled, setStoreQrEnabled] = useState(false);
  const [storeQrTitle, setStoreQrTitle] = useState('امسح الكود للتواصل معنا');
  const [storeQrPrimaryUrl, setStoreQrPrimaryUrl] = useState('');
  const [savingStoreQr, setSavingStoreQr] = useState(false);
  const [savingStoreContact, setSavingStoreContact] = useState(false);

  const clearLocalSession = useAuthStore((s) => s.clearLocalSession);

  const navigate = useNavigate();

  const [autoBackupInfo, setAutoBackupInfo] = useState<{
    dir: string;

    maxBackups: number;

    retention: {
      recent: number;
      daily: number;
      weekly: number;
      manual: number;
      update: number;
    };

    files: Array<{
      file: string;
      fullPath: string;
      size: number;
      createdAt: string;

      reason:
        'startup' | 'hourly' | 'shutdown' | 'manual' | 'update' | 'unknown';
    }>;
  } | null>(null);

  const [choosingBackupDir, setChoosingBackupDir] = useState(false);
  const [runningAutoBackup, setRunningAutoBackup] = useState(false);

  const [cashDrawerSettings, setCashDrawerSettings] =
    useState<CashDrawerSettings>({
      printer_name: '',
      auto_open_cash_sale: true,
    });

  const [cashDrawerPrinters, setCashDrawerPrinters] = useState<
    CashDrawerPrinter[]
  >([]);
  const [savingCashDrawer, setSavingCashDrawer] = useState(false);
  const [testingCashDrawer, setTestingCashDrawer] = useState(false);
  const [loadingCashDrawerPrinters, setLoadingCashDrawerPrinters] =
    useState(false);

  useEffect(() => {
    void loadSettings();
  }, []);

  function showMessage(
    type: 'success' | 'error',

    text: string,

    duration = type === 'error' ? 4500 : 1800,
  ) {
    setPageMessage({
      type,
      text,
    });

    setTimeout(() => {
      setPageMessage(null);
    }, duration);
  }

  async function loadSettings() {
    void window.api
      .getAutoBackupInfo()
      .then((data) => {
        setAutoBackupInfo(data);
      })
      .catch((error) => {
        console.error('Failed to load auto backup info:', error);
      });

    void window.api
      .getCashDrawerPrinters()
      .then((printers) => {
        setCashDrawerPrinters(Array.isArray(printers) ? printers : []);
      })
      .catch((error) => {
        console.error('Failed to load cash drawer printers:', error);
        setCashDrawerPrinters([]);
      });
    try {
      const cachedLicenseStatus = window.__APP_LICENSE_STATUS__;

      const licenseStatusPromise = cachedLicenseStatus
        ? Promise.resolve(cachedLicenseStatus)
        : window.api.getLicenseStatus();

      const [
        barcodeData,
        receiptPrintData,
        loyaltyData,
        licenseData,
        cashDrawerData,
        sessionData,
      ] = await Promise.all([
        window.api.getBarcodePrintSettings(),
        window.api.getReceiptPrintSettings(),
        window.api.getLoyaltySettings(),
        licenseStatusPromise,
        window.api.getCashDrawerSettings(),
        window.api.getSessionSettings(),
      ]);

      setSettings(barcodeData);
      setReceiptPrintSettings(receiptPrintData);
      setLoyaltySettings(loyaltyData);
      setLicenseStatus(licenseData);

      setAppLogoUrl(licenseData.app_logo_url || '');
      setAppName(licenseData.app_name || 'ERP Store');
      setStorePhone(licenseData.store_phone || '');
      setStoreAddress(licenseData.store_address || '');
      setStoreQrEnabled(Boolean(licenseData.store_qr_enabled));
      setStoreQrTitle(licenseData.store_qr_title || 'امسح الكود للتواصل معنا');
      setStoreQrPrimaryUrl(licenseData.store_qr_primary_url || '');

      setCashDrawerSettings(cashDrawerData);
      setSessionSettings(sessionData);
      const loadedTheme = licenseData.app_theme === 'light' ? 'light' : 'dark';

      document.documentElement.setAttribute('data-theme', loadedTheme);
    } catch (error) {
      console.error('Failed to load settings:', error);
      showMessage('error', 'حدث خطأ أثناء تحميل الإعدادات');
    }
  }
  async function handleSaveStoreQrSettings() {
    if (savingStoreQr) return;

    setSavingStoreQr(true);

    try {
      const result = await window.api.saveStoreQrSettings({
        store_qr_enabled: storeQrEnabled,
        store_qr_title: storeQrTitle,
        store_qr_primary_url: storeQrPrimaryUrl,
      });

      if (!result?.success) {
        showMessage('error', result?.message || 'فشل حفظ إعدادات QR');
        return;
      }

      const nextStatus = result.status;

      if (!nextStatus) {
        showMessage('error', 'تم الحفظ لكن لم يتم تحديث بيانات QR');
        return;
      }

      setLicenseStatus(nextStatus);

      window.dispatchEvent(
        new CustomEvent('license-status-changed', {
          detail: nextStatus,
        }),
      );

      showMessage('success', 'تم حفظ إعدادات QR الفاتورة');
    } catch (error) {
      console.error('FAILED SAVE STORE QR SETTINGS:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ إعدادات QR');
    } finally {
      setSavingStoreQr(false);
    }
  }

  async function chooseAutoBackupDir() {
    if (choosingBackupDir) return;

    setChoosingBackupDir(true);

    try {
      const result = await window.api.chooseAutoBackupDir();

      if (result.canceled) return;

      if (!result.success) {
        showMessage(
          'error',
          result.message || 'فشل اختيار مكان النسخ التلقائي',
        );
        return;
      }

      if (result.info) {
        setAutoBackupInfo(result.info);
      } else {
        setAutoBackupInfo(await window.api.getAutoBackupInfo());
      }

      showMessage('success', 'تم اختيار مكان النسخ التلقائي');
    } catch (error) {
      console.error('Failed to choose auto backup dir:', error);
      showMessage('error', 'حدث خطأ أثناء اختيار مكان النسخ التلقائي');
    } finally {
      setChoosingBackupDir(false);
    }
  }

  async function runAutoBackupNow() {
    if (runningAutoBackup) return;

    setRunningAutoBackup(true);

    try {
      const result = await window.api.runAutoBackupNow();

      if (!result.success) {
        showMessage('error', result.message || 'فشل إنشاء النسخة التلقائية');
        return;
      }

      if (result.info) {
        setAutoBackupInfo(result.info);
      } else {
        setAutoBackupInfo(await window.api.getAutoBackupInfo());
      }

      showMessage('success', 'تم إنشاء نسخة تلقائية الآن');
    } catch (error) {
      console.error('Failed to run auto backup:', error);
      showMessage('error', 'حدث خطأ أثناء إنشاء النسخة التلقائية');
    } finally {
      setRunningAutoBackup(false);
    }
  }

  async function reloadCashDrawerPrinters() {
    if (loadingCashDrawerPrinters) return;

    setLoadingCashDrawerPrinters(true);

    try {
      const printers = await window.api.getCashDrawerPrinters();
      setCashDrawerPrinters(printers);
      showMessage('success', 'تم تحديث قائمة الطابعات');
    } catch (error) {
      console.error('Failed to load cash drawer printers:', error);
      showMessage('error', 'فشل تحميل الطابعات');
    } finally {
      setLoadingCashDrawerPrinters(false);
    }
  }

  async function saveCashDrawerSettings() {
    if (savingCashDrawer) return;

    if (!cashDrawerSettings.printer_name.trim()) {
      showMessage('error', 'اختار طابعة درج الكاشير أولًا');
      return;
    }

    setSavingCashDrawer(true);

    try {
      const result = await window.api.saveCashDrawerSettings({
        printer_name: cashDrawerSettings.printer_name,
        auto_open_cash_sale: cashDrawerSettings.auto_open_cash_sale,
      });

      if (!result.success) {
        showMessage('error', result.message || 'فشل حفظ إعدادات درج الكاشير');
        return;
      }

      setCashDrawerSettings(result.settings);
      showMessage('success', 'تم حفظ إعدادات درج الكاشير');
    } catch (error) {
      console.error('Failed to save cash drawer settings:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ إعدادات درج الكاشير');
    } finally {
      setSavingCashDrawer(false);
    }
  }

  async function testOpenCashDrawer() {
    if (testingCashDrawer) return;

    if (!cashDrawerSettings.printer_name.trim()) {
      showMessage('error', 'اختار طابعة درج الكاشير أولًا');
      return;
    }

    setTestingCashDrawer(true);

    try {
      const result = await window.api.openCashDrawer({
        reason: 'test',
      });

      if (!result.success) {
        showMessage('error', result.message || 'فشل فتح درج الكاشير');
        return;
      }

      showMessage('success', 'تم إرسال أمر فتح درج الكاشير');
    } catch (error) {
      console.error('Failed to open cash drawer:', error);
      showMessage('error', 'حدث خطأ أثناء فتح درج الكاشير');
    } finally {
      setTestingCashDrawer(false);
    }
  }

  async function handleSaveSessionSettings() {
    if (savingSessionSettings) return;

    setSavingSessionSettings(true);

    try {
      const saved = await window.api.saveSessionSettings(sessionSettings);

      setSessionSettings(saved);

      // تطبيق التغيير فور الحفظ بدون إعادة تشغيل البرنامج.
      window.dispatchEvent(
        new CustomEvent<SessionSettings>('erp:session-settings-changed', {
          detail: saved,
        }),
      );

      showMessage('success', 'تم حفظ إعدادات أمان الجلسة');
    } catch (error) {
      console.error('Failed to save session settings:', error);

      showMessage(
        'error',
        error instanceof Error ? error.message : 'تعذر حفظ إعدادات أمان الجلسة',
      );
    } finally {
      setSavingSessionSettings(false);
    }
  }

  async function saveSettings() {
    setSaving(true);

    try {
      await window.api.saveBarcodePrintSettings(settings);
      showMessage('success', 'تم حفظ إعدادات الطباعة بنجاح');
    } catch (error) {
      console.error('Failed to save barcode print settings:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ إعدادات الطباعة');
    } finally {
      setSaving(false);
    }
  }

  function setField<K extends keyof BarcodePrintSettings>(
    key: K,
    value: BarcodePrintSettings[K],
  ) {
    setSettings((prev) => ({
      ...prev,
      [key]: value,
    }));
  }

  function setReceiptPrintField<K extends keyof ReceiptPrintSettings>(
    key: K,
    value: ReceiptPrintSettings[K],
  ) {
    setReceiptPrintSettings((prev) =>
      updateReceiptPrintField(prev, key, value),
    );
  }

  function applyReceiptPrintPreset(paperSize: ReceiptPaperSize) {
    if (paperSize === '58mm') {
      setReceiptPrintSettings((prev) => ({
        ...prev,
        receipt_paper_size: '58mm',
        receipt_width_px: 180,
        receipt_padding_top_px: 8,
        receipt_padding_right_px: 3,
        receipt_padding_bottom_px: 8,
        receipt_padding_left_px: 10,
        receipt_font_size_px: 11,
      }));

      return;
    }

    setReceiptPrintSettings((prev) => ({
      ...prev,
      receipt_paper_size: '80mm',
      receipt_width_px: 245,
      receipt_padding_top_px: 10,
      receipt_padding_right_px: 11,
      receipt_padding_bottom_px: 10,
      receipt_padding_left_px: 11,
      receipt_font_size_px: 12,
    }));
  }

  async function handleSaveReceiptPrintSettings() {
    if (savingReceiptPrint) return;

    setSavingReceiptPrint(true);

    try {
      const saved =
        await window.api.saveReceiptPrintSettings(receiptPrintSettings);

      setReceiptPrintSettings(saved);
      showMessage('success', 'تم حفظ إعدادات طباعة الفاتورة');
    } catch (error) {
      console.error('Failed to save receipt print settings:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ إعدادات طباعة الفاتورة');
    } finally {
      setSavingReceiptPrint(false);
    }
  }

  const [savingLoyalty, setSavingLoyalty] = useState(false);
  const [pageMessage, setPageMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [loyaltySettings, setLoyaltySettings] = useState({
    loyalty_enabled: true,
    loyalty_earn_amount: 100,
    loyalty_earn_points: 1,
    loyalty_point_value: 1,
    loyalty_min_redeem_points: 1,
  });

  async function saveLoyaltySettings() {
    if (savingLoyalty) return;

    setSavingLoyalty(true);

    try {
      const saved = await window.api.saveLoyaltySettings({
        loyalty_enabled: Boolean(loyaltySettings.loyalty_enabled),
        loyalty_earn_amount: Math.max(
          1,
          Number(loyaltySettings.loyalty_earn_amount || 1),
        ),
        loyalty_earn_points: Math.max(
          1,
          Number(loyaltySettings.loyalty_earn_points || 1),
        ),
        loyalty_point_value: Math.max(
          0,
          Number(loyaltySettings.loyalty_point_value || 0),
        ),
        loyalty_min_redeem_points: Math.max(
          1,
          Number(loyaltySettings.loyalty_min_redeem_points || 1),
        ),
      });

      setLoyaltySettings(saved);
      showMessage('success', 'تم حفظ إعدادات نقاط الولاء');
    } catch (error) {
      console.error('Failed to save loyalty settings:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ إعدادات النقاط');
    } finally {
      setSavingLoyalty(false);
    }
  }

  async function backupSelectiveData() {
    if (selectiveBackupLoading) {
      return;
    }

    if (selectiveSections.length === 0) {
      showMessage('error', 'اختار نوع بيانات واحد على الأقل');

      return;
    }

    setSelectiveBackupLoading(true);

    try {
      const result = await window.api.backupSelectiveData(selectiveSections);

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل حفظ النسخة الانتقائية');

        return;
      }

      showMessage('success', 'تم حفظ النسخة الانتقائية بنجاح');
    } catch (error) {
      console.error('Failed to create selective backup:', error);

      showMessage('error', 'حدث خطأ أثناء حفظ النسخة الانتقائية');
    } finally {
      setSelectiveBackupLoading(false);
    }
  }

  async function resetKeepingSelectiveData() {
    if (selectiveResetLoading) {
      return;
    }

    if (selectiveSections.length === 0) {
      showMessage('error', 'اختار البيانات التي تريد الاحتفاظ بها بعد التصفير');

      return;
    }

    setSelectiveResetLoading(true);

    try {
      const result =
        await window.api.resetKeepingSelectiveData(selectiveSections);

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل التصفير الانتقائي');

        return;
      }

      /*
       * أي Draft قديم ممكن يشير
       * إلى IDs تم حذفها.
       */
      clearAllErpDrafts(window.localStorage);

      clearLocalSession();

      navigate('/', {
        replace: true,
      });
    } catch (error) {
      console.error('Failed to reset while keeping selected data:', error);

      showMessage('error', 'حدث خطأ أثناء التصفير الانتقائي');
    } finally {
      setSelectiveResetLoading(false);
    }
  }

  async function chooseSelectiveRestoreFile() {
    if (selectiveChooseLoading) {
      return;
    }

    setSelectiveChooseLoading(true);

    try {
      const result = await window.api.chooseSelectiveRestoreFile();

      if (result.canceled) {
        return;
      }

      if (!result.success || !result.manifest || !result.file_name) {
        showMessage('error', result.message || 'تعذر قراءة النسخة الانتقائية');

        return;
      }

      setSelectiveRestorePreview({
        file_name: result.file_name,

        manifest: result.manifest,
      });

      setSelectiveRestoreSections(result.manifest.sections);
    } catch (error) {
      console.error('Failed to choose selective restore file:', error);

      showMessage('error', 'حدث خطأ أثناء قراءة النسخة الانتقائية');
    } finally {
      setSelectiveChooseLoading(false);
    }
  }

  async function restoreSelectiveData() {
    if (selectiveRestoreLoading) {
      return;
    }

    if (selectiveRestoreSections.length === 0) {
      showMessage('error', 'اختار البيانات التي تريد استرجاعها');

      return;
    }

    setSelectiveRestoreLoading(true);

    try {
      const result = await window.api.restoreSelectiveData(
        selectiveRestoreSections,
      );

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل الاسترجاع الانتقائي');

        return;
      }

      showMessage('success', result.message || 'تم الاسترجاع الانتقائي بنجاح');

      setSelectiveRestorePreview(null);

      setSelectiveRestoreSections([]);

      /*
       * عشان App Name / Theme /
       * QR / Settings تتحدث فورًا.
       */
      window.setTimeout(() => {
        window.location.reload();
      }, 700);
    } catch (error) {
      console.error('Failed to restore selective backup:', error);

      showMessage('error', 'حدث خطأ أثناء الاسترجاع الانتقائي');
    } finally {
      setSelectiveRestoreLoading(false);
    }
  }

  async function backupDatabase() {
    if (backupLoading) return;

    setBackupLoading(true);

    try {
      const result = await window.api.backupDatabase();

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل حفظ النسخة الاحتياطية');
        return;
      }

      showMessage('success', 'تم حفظ النسخة الاحتياطية بنجاح');
    } catch (error) {
      console.error('Failed to backup database:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ النسخة الاحتياطية');
    } finally {
      setBackupLoading(false);
    }
  }

  async function restoreDatabase() {
    if (restoreLoading) return;

    setRestoreLoading(true);

    try {
      const result = await window.api.restoreDatabase();

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل استرجاع النسخة الاحتياطية');
        return;
      }

      clearAllErpDrafts(window.localStorage);
      clearLocalSession();

      navigate('/', {
        replace: true,
      });

      return;
    } catch (error) {
      console.error('Failed to restore database:', error);
      showMessage('error', 'حدث خطأ أثناء استرجاع النسخة الاحتياطية');
    } finally {
      setRestoreLoading(false);
    }
  }

  async function resetDatabase() {
    if (resetLoading) return;

    setResetLoading(true);

    try {
      const result = await window.api.resetDatabase();

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل تصفير البرنامج');
        return;
      }
      clearAllErpDrafts(window.localStorage);
      clearLocalSession();

      navigate('/', {
        replace: true,
      });

      return;
    } catch (error) {
      console.error('Failed to reset database:', error);
      showMessage('error', 'حدث خطأ أثناء تصفير البرنامج');
    } finally {
      setResetLoading(false);
    }
  }

  async function handleActivateApp() {
    if (savingActivation) return;

    const code = activationCode.trim();

    if (!code) {
      showMessage('error', 'اكتب كود التفعيل');
      return;
    }

    setSavingActivation(true);

    try {
      const result = await window.api.activateApp(code);

      if (!result.success) {
        showMessage('error', result.message || 'كود التفعيل غير صحيح');
        return;
      }

      if (result.status) {
        setLicenseStatus(result.status);

        window.dispatchEvent(
          new CustomEvent('license-status-changed', {
            detail: result.status,
          }),
        );
      }

      setActivationCode('');
      showMessage('success', 'تم تفعيل البرنامج بنجاح');
    } catch (error) {
      console.error('Failed to activate app:', error);
      showMessage('error', 'حدث خطأ أثناء تفعيل البرنامج');
    } finally {
      setSavingActivation(false);
    }
  }

  async function handleSaveAppLogoUrl() {
    if (savingLogo) return;

    setSavingLogo(true);

    try {
      const result = await window.api.saveAppLogoUrl(appLogoUrl.trim());
      setLicenseStatus(result.status);
      showMessage('success', 'تم حفظ رابط صورة التطبيق');
    } catch (error) {
      console.error('Failed to save app logo url:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ رابط الصورة');
    } finally {
      setSavingLogo(false);
    }
  }

  async function handleChooseAppLogo() {
    if (savingLogo) return;

    setSavingLogo(true);

    try {
      const result = await window.api.chooseAppLogo();

      if (result.canceled) {
        return;
      }

      if (!result.success) {
        showMessage('error', result.message || 'فشل اختيار صورة التطبيق');
        return;
      }

      if (result.logoUrl) {
        setAppLogoUrl(result.logoUrl);
      }

      if (result.status) {
        setLicenseStatus(result.status);
      }

      showMessage('success', 'تم اختيار صورة التطبيق بنجاح');
    } catch (error) {
      console.error('Failed to choose app logo:', error);
      showMessage('error', 'حدث خطأ أثناء اختيار صورة التطبيق');
    } finally {
      setSavingLogo(false);
    }
  }

  async function handleDeactivateApp() {
    if (deactivatingApp) return;

    setDeactivatingApp(true);

    try {
      const result = await window.api.deactivateApp();

      if (!result.success) {
        showMessage('error', result.message || 'فشل إلغاء التفعيل');
        return;
      }

      const freshStatus = await window.api.getLicenseStatus();
      console.log('FRESH STATUS IN RENDERER:', freshStatus);

      setLicenseStatus(freshStatus);

      window.dispatchEvent(
        new CustomEvent('license-status-changed', {
          detail: freshStatus,
        }),
      );

      setShowDeactivateModal(false);
      setConfirmDeactivateApp(false);
      showMessage('success', 'تم إلغاء تفعيل البرنامج');
    } catch (error) {
      console.error('Failed to deactivate app:', error);
      showMessage('error', 'حدث خطأ أثناء إلغاء التفعيل');
    } finally {
      setDeactivatingApp(false);
    }
  }

  async function copyDeviceCode() {
    const code = licenseStatus?.device_code || '';

    if (!code) {
      showMessage('error', 'كود الجهاز غير متاح');
      return;
    }

    try {
      await navigator.clipboard.writeText(code);
      showMessage('success', 'تم نسخ كود الجهاز');
    } catch {
      showMessage('error', 'تعذر نسخ كود الجهاز');
    }
  }

  async function handleSaveAppName() {
    if (savingAppName) return;

    const cleanName = appName.trim();

    if (!cleanName) {
      showMessage('error', 'اكتب اسم المحل');
      return;
    }

    setSavingAppName(true);

    try {
      const result = await window.api.saveAppName(cleanName);

      setLicenseStatus(result.status);
      setAppName(result.status.app_name || cleanName);
      document.title = result.status.app_name || 'ERP Store';

      window.dispatchEvent(
        new CustomEvent('license-status-changed', {
          detail: result.status,
        }),
      );

      showMessage('success', 'تم حفظ اسم المحل');
    } catch (error) {
      console.error('Failed to save app name:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ اسم المحل');
    } finally {
      setSavingAppName(false);
    }
  }

  async function handleSaveStoreContactInfo() {
    if (savingStoreContact) return;

    setSavingStoreContact(true);

    try {
      const result = await window.api.saveStoreContactInfo(
        storePhone.trim(),
        storeAddress.trim(),
      );

      console.log('SAVE STORE CONTACT RESULT:', result);

      if (!result?.success) {
        showMessage('error', result?.message || 'فشل حفظ بيانات الفاتورة');
        return;
      }

      setLicenseStatus(result.status);
      setStorePhone(result.status?.store_phone || '');
      setStoreAddress(result.status?.store_address || '');

      window.dispatchEvent(
        new CustomEvent('license-status-changed', {
          detail: result.status,
        }),
      );

      showMessage('success', 'تم حفظ بيانات الفاتورة');
    } catch (error) {
      console.error('FAILED SAVE STORE CONTACT INFO:', error);
      showMessage(
        'error',
        error instanceof Error
          ? error.message
          : 'حدث خطأ أثناء حفظ بيانات الفاتورة',
      );
    } finally {
      setSavingStoreContact(false);
    }
  }

  return (
    <div
      className="settings-responsive-page"
      style={{
        display: 'grid',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        gridTemplateRows: 'auto minmax(0, 1fr)',
      }}
    >
      <style>
        {`
          .settings-content-scroll {
            scrollbar-width: none;
            -ms-overflow-style: none;
          }

          .settings-content-scroll::-webkit-scrollbar {
            width: 0;
            height: 0;
            display: none;
          }
        `}
      </style>
      {pageMessage && (
        <div
          style={{
            position: 'fixed',
            top: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2147483647,
            padding: '12px 18px',
            borderRadius: '14px',
            background:
              pageMessage.type === 'error'
                ? 'rgba(239,68,68,0.95)'
                : 'rgba(16,185,129,0.95)',
            color: '#fff',
            fontWeight: 800,
            boxShadow: '0 18px 40px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        >
          {pageMessage.text}
        </div>
      )}

      <div
        className="glass-card settings-navigation-tabs"
        style={{
          borderRadius: '18px',
          padding: '10px',
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          direction: 'rtl',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab('store')}
          style={tabButtonStyle(activeTab === 'store')}
        >
          إعدادات المحل
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          style={tabButtonStyle(activeTab === 'backup')}
        >
          النسخ والبيانات
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('loyalty')}
          style={tabButtonStyle(activeTab === 'loyalty')}
        >
          نقاط الولاء
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('barcode')}
          style={tabButtonStyle(activeTab === 'barcode')}
        >
          طباعة الباركود
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('receiptPrint')}
          style={tabButtonStyle(activeTab === 'receiptPrint')}
        >
          طباعة الفاتورة
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('cashDrawer')}
          style={tabButtonStyle(activeTab === 'cashDrawer')}
        >
          درج الكاشير
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('paymentMethods')}
          style={tabButtonStyle(activeTab === 'paymentMethods')}
        >
          الحسابات المالية
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('salesDiscount')}
          style={tabButtonStyle(activeTab === 'salesDiscount')}
        >
          حد خصم الكاشير
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('session')}
          style={tabButtonStyle(activeTab === 'session')}
        >
          أمان الجلسة
        </button>
      </div>

      <div
        className="settings-content-scroll"
        style={{
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          display: 'grid',
          gap: '16px',
          alignContent: 'start',
          paddingBottom: '24px',
        }}
      >
        {activeTab === 'paymentMethods' && <PaymentMethodSettingsPanel />}
        {activeTab === 'salesDiscount' && <SalesDiscountLimitPanel />}
        {activeTab === 'session' && (
          <div
            className="glass-card settings-tab-panel settings-panel-session"
            style={{
              borderRadius: '24px',
              padding: '24px',
              display: 'grid',
              gap: '22px',
              direction: 'rtl',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 8px' }}>أمان الجلسة</h2>

              <p
                style={{
                  margin: 0,
                  color: '#94a3b8',
                  lineHeight: 1.8,
                }}
              >
                التحكم في قفل البرنامج تلقائيًا بعد فترة من عدم استخدامه.
              </p>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                padding: '18px',
                borderRadius: '14px',
                border: '1px solid rgba(148,163,184,0.18)',
                background: 'rgba(148,163,184,0.045)',
                cursor: 'pointer',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gap: '6px',
                }}
              >
                <strong
                  style={{
                    fontSize: '15px',
                    color: '#f8fafc',
                  }}
                >
                  تفعيل القفل التلقائي
                </strong>

                <span
                  style={{
                    fontSize: '13px',
                    color: '#94a3b8',
                    lineHeight: 1.7,
                  }}
                >
                  عند التفعيل، يتم قفل الجلسة إذا لم يحدث أي نشاط خلال المدة
                  المحددة.
                </span>
              </div>

              <input
                type="checkbox"
                checked={sessionSettings.auto_lock_enabled}
                disabled={savingSessionSettings}
                onChange={(event) =>
                  setSessionSettings((current) => ({
                    ...current,
                    auto_lock_enabled: event.target.checked,
                  }))
                }
                style={{
                  width: '21px',
                  height: '21px',
                  accentColor: '#10b981',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              />
            </label>

            <div
              style={{
                display: 'grid',
                gap: '12px',
                opacity: sessionSettings.auto_lock_enabled ? 1 : 0.55,
              }}
            >
              <label
                htmlFor="session-idle-minutes"
                style={{
                  color: '#e2e8f0',
                  fontSize: '14px',
                  fontWeight: 700,
                }}
              >
                قفل الجلسة بعد عدم نشاط لمدة
              </label>

              <select
                id="session-idle-minutes"
                value={sessionSettings.idle_minutes}
                disabled={
                  !sessionSettings.auto_lock_enabled || savingSessionSettings
                }
                onChange={(event) => {
                  const minutes = Number(event.target.value);

                  if (isSessionIdleMinutes(minutes)) {
                    setSessionSettings((current) => ({
                      ...current,
                      idle_minutes: minutes,
                    }));
                  }
                }}
                style={{
                  width: 'min(320px, 100%)',
                  padding: '13px 15px',
                  borderRadius: '12px',
                  background: '#1e293b',
                  border: '1px solid rgba(148,163,184,0.28)',
                  color: '#f8fafc',
                  fontSize: '14px',
                  fontWeight: 700,
                  outline: 'none',
                  cursor: sessionSettings.auto_lock_enabled
                    ? 'pointer'
                    : 'not-allowed',
                }}
              >
                {SESSION_IDLE_MINUTES_OPTIONS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes < 60
                      ? `${minutes} دقيقة`
                      : minutes === 60
                        ? 'ساعة واحدة'
                        : minutes === 120
                          ? 'ساعتان'
                          : `${minutes / 60} ساعات`}
                  </option>
                ))}
              </select>
            </div>

            <div
              style={{
                padding: '14px 16px',
                borderRadius: '12px',
                background: 'rgba(59,130,246,0.07)',
                border: '1px solid rgba(59,130,246,0.20)',
                color: '#cbd5e1',
                fontSize: '13px',
                lineHeight: 1.9,
              }}
            >
              {sessionSettings.auto_lock_enabled
                ? `القفل التلقائي مفعل. سيتم قفل الجلسة بعد ${sessionSettings.idle_minutes} دقيقة من عدم النشاط.`
                : 'القفل التلقائي متوقف. لن يتم قفل الجلسة بسبب عدم النشاط.'}

              <div
                style={{
                  color: '#94a3b8',
                  marginTop: '5px',
                }}
              >
                تعطيل الحساب أو تغيير كلمة المرور أو تسجيل الخروج اليدوي يظل
                مؤثرًا بغض النظر عن هذا الإعداد.
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-start',
              }}
            >
              <button
                type="button"
                onClick={() => void handleSaveSessionSettings()}
                disabled={savingSessionSettings}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingSessionSettings ? 0.6 : 1,
                  cursor: savingSessionSettings ? 'not-allowed' : 'pointer',
                }}
              >
                {savingSessionSettings ? 'جاري الحفظ...' : 'حفظ إعدادات الجلسة'}
              </button>
            </div>
          </div>
        )}

        {activeTab === 'backup' && (
          <div
            className="glass-card settings-tab-panel settings-panel-backup"
            style={{
              borderRadius: '24px',
              padding: '24px',
              display: 'grid',
              gap: '16px',
              direction: 'rtl',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 8px' }}>
                النسخ الاحتياطي واسترجاع البيانات
              </h2>
              <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
                احفظ نسخة من قاعدة البيانات أو استرجع نسخة قديمة عند الحاجة.
              </p>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(245,158,11,0.10)',
                border: '1px solid rgba(245,158,11,0.25)',
                color: '#fde68a',
                fontWeight: 700,
                lineHeight: 1.8,
              }}
            >
              نصيحة: اعمل نسخة احتياطية يوميًا قبل إغلاق المحل، واحتفظ بها على
              فلاشة أو Google Drive.
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '16px',
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
                display: 'grid',
                gap: '12px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>النسخ التلقائي</h3>
                <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.7 }}>
                  البرنامج ينشئ نسخة عند الفتح، وكل ساعة، وعند الإغلاق، ويمكن
                  إنشاء نسخة يدويًا. نظام الاحتفاظ يحافظ على نسخ حديثة + يومية +
                  أسبوعية بدل حذف كل التاريخ بعد عدة ساعات.
                </p>
              </div>

              <div
                dir="ltr"
                style={{
                  padding: '12px',
                  borderRadius: '12px',
                  background: 'rgba(15,23,42,0.55)',
                  border: '1px solid rgba(148,163,184,0.18)',
                  color: '#e5e7eb',
                  fontWeight: 800,
                  overflowX: 'visible',
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                }}
              >
                {autoBackupInfo?.dir || '—'}
              </div>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void chooseAutoBackupDir()}
                  disabled={choosingBackupDir}
                  style={{
                    ...primaryButtonStyle,
                    opacity: choosingBackupDir ? 0.6 : 1,
                    cursor: choosingBackupDir ? 'not-allowed' : 'pointer',
                  }}
                >
                  {choosingBackupDir
                    ? 'جاري الاختيار...'
                    : 'اختيار مكان النسخ التلقائي'}
                </button>

                <button
                  type="button"
                  onClick={() => void runAutoBackupNow()}
                  disabled={runningAutoBackup}
                  style={{
                    ...primaryButtonStyle,
                    opacity: runningAutoBackup ? 0.6 : 1,
                    cursor: runningAutoBackup ? 'not-allowed' : 'pointer',
                  }}
                >
                  {runningAutoBackup
                    ? 'جاري إنشاء النسخة...'
                    : 'إنشاء نسخة الآن'}
                </button>
              </div>

              <div
                style={{
                  display: 'grid',
                  gap: '8px',
                }}
              >
                <strong
                  style={{
                    color: '#cbd5e1',
                  }}
                >
                  النسخ المحفوظة: {autoBackupInfo?.files?.length || 0}
                </strong>

                {autoBackupInfo?.retention && (
                  <span
                    style={{
                      color: '#94a3b8',

                      fontSize: '13px',

                      lineHeight: 1.7,
                    }}
                  >
                    الاحتفاظ: آخر {autoBackupInfo.retention.recent} نسخة حديثة،{' '}
                    {autoBackupInfo.retention.daily} يومية،{' '}
                    {autoBackupInfo.retention.weekly} أسبوعية، وآخر{' '}
                    {autoBackupInfo.retention.manual} نسخ يدوية و
                    {autoBackupInfo.retention.update} قبل التحديثات.
                  </span>
                )}

                <details className="stock-sessions-collapse settings-backup-files-collapse">
                  <summary className="stock-sessions-toggle">
                    <span>
                      عرض ملفات النسخ المحفوظة
                      {' ('}
                      {autoBackupInfo?.files?.length || 0}
                      {')'}
                    </span>
                    <span className="stock-sessions-chevron" aria-hidden="true">
                      {'\u2304'}
                    </span>
                  </summary>

                  <div className="settings-backup-files-list" tabIndex={0}>
                    {(autoBackupInfo?.files || []).length === 0 ? (
                      <span style={{ color: '#94a3b8' }}>
                        لا توجد نسخ تلقائية حتى الآن
                      </span>
                    ) : (
                      (autoBackupInfo?.files || []).map((file) => (
                        <div
                          className="settings-backup-file"
                          key={file.fullPath}
                          style={{
                            padding: '10px',
                            borderRadius: '10px',
                            background: 'rgba(255,255,255,0.03)',
                            border: '1px solid rgba(255,255,255,0.06)',
                            display: 'grid',
                            gap: '4px',
                          }}
                        >
                          <strong>{file.file}</strong>
                          <span
                            style={{
                              color: '#64748b',

                              fontSize: '12px',
                            }}
                          >
                            {BACKUP_REASON_LABELS[file.reason]}
                            {' • '}
                            {(file.size / 1024 / 1024).toFixed(2)}
                            {' MB • '}
                            {formatStoreExecutionTime(file.createdAt)}
                          </span>
                          <span
                            dir="ltr"
                            style={{ color: '#94a3b8', fontSize: '12px' }}
                          >
                            {file.fullPath}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </details>
              </div>
            </div>

            <div
              style={{
                padding: '16px',

                borderRadius: '16px',

                background: 'rgba(59,130,246,0.08)',

                border: '1px solid rgba(96,165,250,0.22)',

                display: 'grid',

                gap: '14px',
              }}
            >
              <div>
                <h3
                  style={{
                    margin: '0 0 6px',
                  }}
                >
                  النسخة الانتقائية
                </h3>

                <p
                  style={{
                    margin: 0,

                    color: '#94a3b8',

                    lineHeight: 1.8,
                  }}
                >
                  اختار البيانات التي تريد الاحتفاظ بها. تقدر تحفظها كنسخة
                  انتقائية عادية، أو تستخدم زر "تصفير مع الاحتفاظ بالمحدد" فيعمل
                  البرنامج Full Safety Backup ثم يصفر بيانات التشغيل ويرجع
                  الاختيارات تلقائيًا.
                </p>
              </div>

              <div
                style={{
                  display: 'grid',

                  gridTemplateColumns:
                    'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',

                  gap: '10px',
                }}
              >
                {SELECTIVE_BACKUP_SECTIONS.map((section) => (
                  <label
                    key={section}
                    style={{
                      display: 'flex',

                      alignItems: 'center',

                      gap: '10px',

                      padding: '12px',

                      borderRadius: '12px',

                      background: selectiveSections.includes(section)
                        ? 'rgba(59,130,246,0.12)'
                        : 'rgba(255,255,255,0.03)',

                      border: '1px solid rgba(148,163,184,0.15)',

                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"

                      checked={selectiveSections.includes(section)}

                      onChange={() =>
                        setSelectiveSections((current) =>
                          toggleSelectiveSection(current, section),
                        )
                      }
                    />

                    <span>{SELECTIVE_BACKUP_SECTION_LABELS[section]}</span>
                  </label>
                ))}
              </div>

              <div
                style={{
                  color: '#94a3b8',

                  fontSize: '13px',

                  lineHeight: 1.8,
                }}
              >
                ملاحظة: المديونيات والمستحقات يتم استرجاعها كأرصدة افتتاحية
                قابلة للسداد، ولا يتم احتسابها كمبيعات أو مشتريات جديدة. اختيار
                مديونيات العملاء يضيف العملاء تلقائيًا، واختيار مستحقات الموردين
                يضيف الموردين، وأوامر الشراء المفتوحة تضيف المنتجات والموردين.
                أرصدة الخزنة والبنك والمحافظ ترجع كأرصدة افتتاحية فقط بدون نقل
                تاريخ الحركات القديمة. عند التصفير مع الاحتفاظ بالمستخدمين، تظل
                كلمات مرورهم محفوظة وتُعطّل حساباتهم لحين إعادة تفعيلها. أما
                استيراد المستخدمين من نسخة خارجية فيتطلب تعيين كلمات مرور جديدة
                لهم.
              </div>

              <div
                style={{
                  display: 'flex',

                  gap: '10px',

                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"

                  onClick={() => void backupSelectiveData()}

                  disabled={selectiveBackupLoading}

                  style={{
                    ...primaryButtonStyle,

                    opacity: selectiveBackupLoading ? 0.6 : 1,
                  }}
                >
                  {selectiveBackupLoading
                    ? 'جاري إنشاء النسخة...'
                    : 'حفظ نسخة انتقائية'}
                </button>

                <button
                  type="button"

                  onClick={() => void chooseSelectiveRestoreFile()}

                  disabled={selectiveChooseLoading}

                  style={primaryButtonStyle}
                >
                  {selectiveChooseLoading
                    ? 'جاري قراءة الملف...'
                    : 'اختيار نسخة انتقائية للاسترجاع'}
                </button>

                <button
                  type="button"

                  onClick={() => void resetKeepingSelectiveData()}

                  disabled={selectiveResetLoading}

                  style={{
                    ...dangerButtonStyle,

                    opacity: selectiveResetLoading ? 0.6 : 1,

                    cursor: selectiveResetLoading ? 'not-allowed' : 'pointer',

                    background: 'rgba(180,83,9,0.28)',

                    border: '1px solid rgba(251,146,60,0.50)',

                    color: '#fed7aa',
                  }}
                >
                  {selectiveResetLoading
                    ? 'جاري التصفير والاسترجاع...'
                    : 'تصفير مع الاحتفاظ بالمحدد'}
                </button>
              </div>

              {selectiveRestorePreview && (
                <div
                  style={{
                    padding: '14px',

                    borderRadius: '14px',

                    background: 'rgba(15,23,42,0.55)',

                    border: '1px solid rgba(148,163,184,0.16)',

                    display: 'grid',

                    gap: '12px',
                  }}
                >
                  <div>
                    <strong>{selectiveRestorePreview.file_name}</strong>

                    <div
                      style={{
                        marginTop: '4px',

                        color: '#64748b',

                        fontSize: '12px',
                      }}
                    >
                      الإصدار: {selectiveRestorePreview.manifest.app_version}
                      {' • '}
                      {formatStoreExecutionTime(
                        selectiveRestorePreview.manifest.created_at,
                      )}
                    </div>
                  </div>

                  <strong>اختار ما تريد استرجاعه:</strong>

                  <div
                    style={{
                      display: 'grid',

                      gridTemplateColumns:
                        'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',

                      gap: '8px',
                    }}
                  >
                    {selectiveRestorePreview.manifest.sections.map(
                      (section) => (
                        <label
                          key={section}
                          style={{
                            display: 'flex',

                            gap: '10px',

                            alignItems: 'center',

                            padding: '10px',

                            borderRadius: '10px',

                            background: 'rgba(255,255,255,0.03)',
                          }}
                        >
                          <input
                            type="checkbox"

                            checked={selectiveRestoreSections.includes(section)}

                            onChange={() =>
                              setSelectiveRestoreSections((current) =>
                                toggleSelectiveSection(current, section),
                              )
                            }
                          />

                          <span>
                            {SELECTIVE_BACKUP_SECTION_LABELS[section]}

                            {' — '}

                            {selectiveRestorePreview.manifest.counts[section] ??
                              0}
                          </span>
                        </label>
                      ),
                    )}
                  </div>

                  <div
                    style={{
                      color: '#fde68a',

                      fontSize: '13px',

                      lineHeight: 1.8,
                    }}
                  >
                    لو النسخة تحتوي مستخدمين، الحسابات المسترجعة ستكون غير مفعلة
                    لحين تحديد كلمة مرور جديدة لها من إدارة المستخدمين. المدير
                    الحالي لن يتم استبداله.
                  </div>

                  <button
                    type="button"

                    onClick={() => void restoreSelectiveData()}

                    disabled={selectiveRestoreLoading}

                    style={{
                      ...dangerButtonStyle,

                      width: 'fit-content',

                      opacity: selectiveRestoreLoading ? 0.6 : 1,
                    }}
                  >
                    {selectiveRestoreLoading
                      ? 'جاري الاسترجاع...'
                      : 'استرجاع البيانات المحددة'}
                  </button>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={backupDatabase}
                disabled={backupLoading}
                style={{
                  ...primaryButtonStyle,
                  opacity: backupLoading ? 0.6 : 1,
                  cursor: backupLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {backupLoading ? 'جاري الحفظ...' : 'حفظ نسخة احتياطية'}
              </button>

              <button
                type="button"
                onClick={restoreDatabase}
                disabled={restoreLoading}
                style={{
                  ...dangerButtonStyle,
                  opacity: restoreLoading ? 0.6 : 1,
                  cursor: restoreLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {restoreLoading ? 'جاري الاسترجاع...' : 'استرجاع نسخة احتياطية'}
              </button>

              <button
                type="button"
                onClick={() => void resetDatabase()}
                disabled={resetLoading}
                style={{
                  ...dangerButtonStyle,
                  opacity: resetLoading ? 0.6 : 1,
                  cursor: resetLoading ? 'not-allowed' : 'pointer',
                  background: 'rgba(127,29,29,0.35)',
                  border: '1px solid rgba(248,113,113,0.45)',
                  color: '#fecaca',
                }}
              >
                {resetLoading
                  ? 'جاري التصفير...'
                  : 'تصفير البرنامج ومسح كل البيانات'}
              </button>
            </div>
          </div>
        )}
        {activeTab === 'store' && (
          <div
            className="glass-card settings-tab-panel settings-panel-store"
            style={{
              borderRadius: '24px',
              padding: '24px',
              display: 'grid',
              gap: '16px',
              direction: 'rtl',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 8px' }}>إعدادات المحل</h2>
              <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
                إدارة تفعيل البرنامج وصورة التطبيق التي تظهر في اللوجن والواجهة.
              </p>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                gap: '12px',
              }}
            >
              <div style={statCardStyle}>
                الحالة
                <strong
                  style={{
                    color: licenseStatus?.activated ? '#6ee7b7' : '#fdba74',
                  }}
                >
                  {licenseStatus?.activated
                    ? 'مفعل'
                    : licenseStatus?.expired
                      ? 'انتهت التجربة'
                      : 'تجربة'}
                </strong>
              </div>

              <div style={statCardStyle}>
                الأيام المتبقية
                <strong>
                  {licenseStatus?.activated
                    ? '∞'
                    : (licenseStatus?.days_left ?? 0)}
                </strong>
              </div>

              <div style={statCardStyle}>
                مدة التجربة
                <strong>{licenseStatus?.trial_days ?? 7} أيام</strong>
              </div>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '16px',
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
                display: 'grid',
                gap: '10px',
              }}
            >
              <div style={{ color: '#94a3b8', fontWeight: 900 }}>
                كود الجهاز
              </div>

              <div
                dir="ltr"
                style={{
                  fontSize: '20px',
                  fontWeight: 900,
                  letterSpacing: '1px',
                  color: '#f8fafc',
                  background: 'rgba(15,23,42,0.55)',
                  border: '1px solid rgba(148,163,184,0.18)',
                  borderRadius: '12px',
                  padding: '12px',
                  textAlign: 'center',
                  direction: 'ltr',
                  unicodeBidi: 'bidi-override',
                }}
              >
                {licenseStatus?.device_code || '—'}
              </div>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void copyDeviceCode()}
                  style={primaryButtonStyle}
                >
                  نسخ كود الجهاز
                </button>

                <span
                  style={{
                    color: '#64748b',
                    fontWeight: 700,
                    alignSelf: 'center',
                  }}
                >
                  ابعت الكود ده لصاحب البرنامج للحصول على كود التفعيل.
                </span>
              </div>
            </div>

            <div
              className="settings-action-fields settings-action-fields-double"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 1fr) auto auto',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div>
                <label style={labelStyle}>كود التفعيل</label>
                <input
                  value={activationCode}
                  onChange={(e) => setActivationCode(e.target.value)}
                  placeholder="اكتب كود التفعيل"
                  style={inputStyle}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleActivateApp()}
                disabled={savingActivation}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingActivation ? 0.6 : 1,
                  cursor: savingActivation ? 'not-allowed' : 'pointer',
                }}
              >
                {savingActivation ? 'جاري التفعيل...' : 'تفعيل'}
              </button>
              {licenseStatus?.activated && (
                <button
                  type="button"
                  onClick={() => setShowDeactivateModal(true)}
                  disabled={deactivatingApp}
                  style={{
                    ...dangerButtonStyle,
                    opacity: deactivatingApp ? 0.6 : 1,
                    cursor: deactivatingApp ? 'not-allowed' : 'pointer',
                  }}
                >
                  {deactivatingApp ? 'جاري إلغاء التفعيل...' : 'إلغاء التفعيل'}
                </button>
              )}
            </div>

            <div
              className="settings-action-fields settings-action-fields-single"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 1fr) auto',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div>
                <label style={labelStyle}>اسم المحل</label>
                <input
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  placeholder="مثال: Lamar Store"
                  style={inputStyle}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleSaveAppName()}
                disabled={savingAppName}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingAppName ? 0.6 : 1,
                  cursor: savingAppName ? 'not-allowed' : 'pointer',
                }}
              >
                {savingAppName ? 'جاري الحفظ...' : 'حفظ الاسم'}
              </button>
            </div>

            <div
              className="settings-action-fields settings-contact-fields"
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'minmax(180px, 0.8fr) minmax(260px, 1.2fr) auto',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div>
                <label style={labelStyle}>رقم المحل على الفاتورة</label>
                <input
                  value={storePhone}
                  onChange={(e) => setStorePhone(e.target.value)}
                  placeholder="مثال: 01000000000"
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>عنوان المحل على الفاتورة</label>
                <input
                  value={storeAddress}
                  onChange={(e) => setStoreAddress(e.target.value)}
                  placeholder="مثال: القاهرة - شارع ..."
                  style={inputStyle}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleSaveStoreContactInfo()}
                disabled={savingStoreContact}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingStoreContact ? 0.6 : 1,
                  cursor: savingStoreContact ? 'not-allowed' : 'pointer',
                }}
              >
                {savingStoreContact ? 'جاري الحفظ...' : 'حفظ بيانات الفاتورة'}
              </button>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '16px',
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
                display: 'grid',
                gap: '12px',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>إعدادات QR الفاتورة</h3>
                <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.7 }}>
                  ضع رابط واحد يفتح قائمة روابط المحل مثل Linktree أو صفحة
                  واتساب أو صفحة فيسبوك.
                </p>
              </div>

              <label style={checkboxRowStyle}>
                <input
                  type="checkbox"
                  checked={storeQrEnabled}
                  onChange={(e) => setStoreQrEnabled(e.target.checked)}
                />
                <span>إظهار QR على فاتورة المبيعات</span>
              </label>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
                  gap: '12px',
                }}
              >
                <div>
                  <label style={labelStyle}>النص أسفل QR</label>
                  <input
                    value={storeQrTitle}
                    onChange={(e) => setStoreQrTitle(e.target.value)}
                    placeholder="امسح الكود للتواصل معنا"
                    style={inputStyle}
                  />
                </div>

                <div>
                  <label style={labelStyle}>رابط QR</label>
                  <input
                    value={storeQrPrimaryUrl}
                    onChange={(e) => setStoreQrPrimaryUrl(e.target.value)}
                    placeholder="مثال: https://linktr.ee/store-name"
                    dir="ltr"
                    style={inputStyle}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleSaveStoreQrSettings()}
                disabled={savingStoreQr}
                style={{
                  ...primaryButtonStyle,
                  justifySelf: 'start',
                  opacity: savingStoreQr ? 0.6 : 1,
                  cursor: savingStoreQr ? 'not-allowed' : 'pointer',
                }}
              >
                {savingStoreQr ? 'جاري الحفظ...' : 'حفظ إعدادات QR'}
              </button>
            </div>

            <div
              className="settings-action-fields settings-action-fields-double"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(220px, 1fr) auto auto',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div>
                <label style={labelStyle}>رابط / مسار صورة التطبيق</label>
                <input
                  value={appLogoUrl}
                  onChange={(e) => setAppLogoUrl(e.target.value)}
                  placeholder="اختار صورة من الجهاز أو ضع رابط صورة"
                  style={inputStyle}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleChooseAppLogo()}
                disabled={savingLogo}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingLogo ? 0.6 : 1,
                  cursor: savingLogo ? 'not-allowed' : 'pointer',
                }}
              >
                اختيار صورة
              </button>

              <button
                type="button"
                onClick={() => void handleSaveAppLogoUrl()}
                disabled={savingLogo}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingLogo ? 0.6 : 1,
                  cursor: savingLogo ? 'not-allowed' : 'pointer',
                }}
              >
                حفظ
              </button>
            </div>

            {appLogoUrl.trim() && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  padding: '14px',
                  borderRadius: '16px',
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <img
                  key={appLogoUrl}
                  src={appLogoUrl}
                  alt="App Logo"
                  style={{
                    width: '72px',
                    height: '72px',
                    borderRadius: '18px',
                    objectFit: 'cover',
                    background: 'rgba(255,255,255,0.08)',
                  }}
                  onLoad={(e) => {
                    e.currentTarget.style.display = 'block';
                  }}
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />

                <div style={{ color: '#94a3b8', fontWeight: 700 }}>
                  معاينة الصورة الخارجية
                </div>
              </div>
            )}
          </div>
        )}
        {activeTab === 'cashDrawer' && (
          <div
            className="glass-card settings-tab-panel settings-panel-cashDrawer"
            style={{
              borderRadius: '24px',
              padding: '24px',
              display: 'grid',
              gap: '16px',
              direction: 'rtl',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 8px' }}>إعدادات درج الكاشير</h2>
              <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
                اختار الطابعة الحرارية المتوصل بها درج الكاشير، ويمكن فتح الدرج
                تلقائيًا بعد بيع الكاش.
              </p>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(59,130,246,0.10)',
                border: '1px solid rgba(59,130,246,0.25)',
                color: '#bfdbfe',
                fontWeight: 700,
                lineHeight: 1.8,
              }}
            >
              لازم درج الكاشير يكون متوصل في الطابعة من منفذ RJ11 / RJ12،
              والطابعة تكون متسطبة على ويندوز.
            </div>

            <div
              className="settings-action-fields settings-action-fields-single"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(240px, 1fr) auto',
                gap: '12px',
                alignItems: 'end',
              }}
            >
              <div>
                <label style={labelStyle}>طابعة درج الكاشير</label>
                <select
                  value={cashDrawerSettings.printer_name}
                  onChange={(e) =>
                    setCashDrawerSettings((prev) => ({
                      ...prev,
                      printer_name: e.target.value,
                    }))
                  }
                  style={inputStyle}
                >
                  <option value="">اختار الطابعة</option>
                  {cashDrawerPrinters.map((printer) => (
                    <option key={printer.name} value={printer.name}>
                      {printer.displayName || printer.name}
                      {printer.isDefault ? ' — الافتراضية' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => void reloadCashDrawerPrinters()}
                disabled={loadingCashDrawerPrinters}
                style={{
                  ...primaryButtonStyle,
                  opacity: loadingCashDrawerPrinters ? 0.6 : 1,
                  cursor: loadingCashDrawerPrinters ? 'not-allowed' : 'pointer',
                }}
              >
                {loadingCashDrawerPrinters
                  ? 'جاري التحديث...'
                  : 'تحديث الطابعات'}
              </button>
            </div>

            <label style={checkboxRowStyle}>
              <input
                type="checkbox"
                checked={cashDrawerSettings.auto_open_cash_sale}
                onChange={(e) =>
                  setCashDrawerSettings((prev) => ({
                    ...prev,
                    auto_open_cash_sale: e.target.checked,
                  }))
                }
              />
              <span>فتح الدرج تلقائيًا بعد حفظ فاتورة بيع كاش</span>
            </label>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => void saveCashDrawerSettings()}
                disabled={savingCashDrawer}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingCashDrawer ? 0.6 : 1,
                  cursor: savingCashDrawer ? 'not-allowed' : 'pointer',
                }}
              >
                {savingCashDrawer ? 'جاري الحفظ...' : 'حفظ إعدادات الدرج'}
              </button>

              <button
                type="button"
                onClick={() => void testOpenCashDrawer()}
                disabled={testingCashDrawer}
                style={{
                  ...dangerButtonStyle,
                  opacity: testingCashDrawer ? 0.6 : 1,
                  cursor: testingCashDrawer ? 'not-allowed' : 'pointer',
                }}
              >
                {testingCashDrawer ? 'جاري الاختبار...' : 'اختبار فتح الدرج'}
              </button>
            </div>

            <div
              dir="ltr"
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'rgba(15,23,42,0.55)',
                border: '1px solid rgba(148,163,184,0.18)',
                color: '#e5e7eb',
                fontWeight: 800,
                overflowX: 'visible',
                whiteSpace: 'normal',
                overflowWrap: 'anywhere',
              }}
            >
              {cashDrawerSettings.printer_name || 'لم يتم اختيار طابعة بعد'}
            </div>
          </div>
        )}
        {activeTab === 'barcode' && (
          <div
            className="glass-card settings-tab-panel settings-panel-barcode"
            style={{ borderRadius: '24px', padding: '24px' }}
          >
            <h2 style={{ marginTop: 0 }}>إعدادات طباعة الباركود</h2>
            <p style={{ color: '#94a3b8' }}>
              اضبط هنا مقاس الليبل ومكان كل عنصر داخله.
            </p>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                gap: '16px',
                marginTop: '20px',
              }}
            >
              <div>
                <label style={labelStyle}>عرض الليبل (مم)</label>
                <input
                  type="number"
                  value={settings.barcode_label_width_mm}
                  onChange={(e) =>
                    setField('barcode_label_width_mm', Number(e.target.value))
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>ارتفاع الليبل (مم)</label>
                <input
                  type="number"
                  value={settings.barcode_label_height_mm}
                  onChange={(e) =>
                    setField('barcode_label_height_mm', Number(e.target.value))
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>عدد النسخ</label>
                <input
                  type="number"
                  min={1}
                  value={settings.barcode_copies}
                  onChange={(e) =>
                    setField('barcode_copies', Number(e.target.value))
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>ارتفاع صورة الباركود</label>
                <input
                  type="number"
                  min={10}
                  value={settings.barcode_svg_height}
                  onChange={(e) =>
                    setField('barcode_svg_height', Number(e.target.value))
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>تحريك المحتوى يمين / شمال (مم)</label>
                <input
                  type="number"
                  step="0.1"
                  value={settings.barcode_content_offset_x_mm}
                  onChange={(e) =>
                    setField(
                      'barcode_content_offset_x_mm',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>موجب = يمين، سالب = شمال</small>
              </div>

              <div>
                <label style={labelStyle}>تحريك المحتوى فوق / تحت (مم)</label>
                <input
                  type="number"
                  step="0.1"
                  value={settings.barcode_content_offset_y_mm}
                  onChange={(e) =>
                    setField(
                      'barcode_content_offset_y_mm',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>موجب = تحت، سالب = فوق</small>
              </div>
            </div>

            <div style={{ marginTop: '16px' }}>
              <label style={checkboxRowStyle}>
                <input
                  type="checkbox"
                  checked={settings.barcode_auto_print_after_save}
                  onChange={(e) =>
                    setField('barcode_auto_print_after_save', e.target.checked)
                  }
                />
                <span>طباعة تلقائية بعد حفظ المنتج</span>
              </label>
            </div>

            <div
              className="settings-barcode-editors"
              style={{ marginTop: '24px', display: 'grid', gap: '16px' }}
            >
              <BarcodeItemEditor
                title="اسم المحل"
                fontSize={settings.barcode_store_name_font_size}
                position={settings.barcode_store_name_position}
                align={settings.barcode_store_name_align}
                onFontSizeChange={(value) =>
                  setField('barcode_store_name_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_store_name_position', value)
                }
                onAlignChange={(value) =>
                  setField('barcode_store_name_align', value)
                }
              />
              <BarcodeItemEditor
                title="اسم المنتج"
                fontSize={settings.barcode_name_font_size}
                position={settings.barcode_name_position}
                align={settings.barcode_name_align}
                onFontSizeChange={(value) =>
                  setField('barcode_name_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_name_position', value)
                }
                onAlignChange={(value) => setField('barcode_name_align', value)}
              />

              <BarcodeItemEditor
                title="السعر"
                fontSize={settings.barcode_price_font_size}
                position={settings.barcode_price_position}
                align={settings.barcode_price_align}
                onFontSizeChange={(value) =>
                  setField('barcode_price_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_price_position', value)
                }
                onAlignChange={(value) =>
                  setField('barcode_price_align', value)
                }
              />

              <BarcodeItemEditor
                title="المقاس"
                fontSize={settings.barcode_size_font_size}
                position={settings.barcode_size_position}
                align={settings.barcode_size_align}
                onFontSizeChange={(value) =>
                  setField('barcode_size_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_size_position', value)
                }
                onAlignChange={(value) => setField('barcode_size_align', value)}
              />

              <BarcodeItemEditor
                title="اللون"
                fontSize={settings.barcode_color_font_size}
                position={settings.barcode_color_position}
                align={settings.barcode_color_align}
                onFontSizeChange={(value) =>
                  setField('barcode_color_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_color_position', value)
                }
                onAlignChange={(value) =>
                  setField('barcode_color_align', value)
                }
              />

              <BarcodeItemEditor
                title="رقم الباركود"
                fontSize={settings.barcode_value_font_size}
                position={settings.barcode_value_position}
                align={settings.barcode_value_align}
                onFontSizeChange={(value) =>
                  setField('barcode_value_font_size', value)
                }
                onPositionChange={(value) =>
                  setField('barcode_value_position', value)
                }
                onAlignChange={(value) =>
                  setField('barcode_value_align', value)
                }
              />
            </div>

            <div style={{ marginTop: '24px', display: 'flex', gap: '12px' }}>
              <button
                onClick={() => void saveSettings()}
                disabled={saving}
                style={primaryButtonStyle}
              >
                {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
              </button>
            </div>
          </div>
        )}

        {activeTab === 'receiptPrint' && (
          <div
            className="glass-card settings-tab-panel settings-panel-receiptPrint"
            style={{
              borderRadius: '24px',
              padding: '24px',
              display: 'grid',
              gap: '16px',
              direction: 'rtl',
            }}
          >
            <div>
              <h2 style={{ margin: '0 0 8px' }}>إعدادات طباعة الفاتورة</h2>
              <p style={{ margin: 0, color: '#94a3b8', lineHeight: 1.8 }}>
                اضبط مقاس الفاتورة والهوامش حسب الطابعة الحرارية. الإعداد
                الافتراضي مناسب لطابعة 80mm.
              </p>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  marginTop: '16px',
                  padding: '14px',
                  borderRadius: '14px',
                  border: '1px solid rgba(59,130,246,0.25)',
                  background: receiptPrintSettings.receipt_silent_print
                    ? 'rgba(37,99,235,0.12)'
                    : 'rgba(255,255,255,0.04)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={receiptPrintSettings.receipt_silent_print}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_silent_print',
                      e.target.checked,
                    )
                  }
                />

                <div>
                  <div style={{ fontWeight: 900 }}>الطباعة الصامتة</div>

                  <div
                    style={{
                      color: '#94a3b8',
                      fontSize: '12px',
                      marginTop: '4px',
                    }}
                  >
                    تطبع الفاتورة مباشرة على طابعة Windows الافتراضية بدون إظهار
                    نافذة الطباعة.
                  </div>
                </div>
              </label>
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => applyReceiptPrintPreset('80mm')}
                style={primaryButtonStyle}
              >
                مقاس 80mm
              </button>

              <button
                type="button"
                onClick={() => applyReceiptPrintPreset('58mm')}
                style={primaryButtonStyle}
              >
                مقاس 58mm
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 190px), 1fr))',
                gap: '12px',
              }}
            >
              <div>
                <label style={labelStyle}>نوع الورق</label>
                <select
                  value={receiptPrintSettings.receipt_paper_size}
                  onChange={(e) => {
                    const value = e.target.value as ReceiptPaperSize;

                    if (value === '80mm' || value === '58mm') {
                      applyReceiptPrintPreset(value);
                      return;
                    }

                    setReceiptPrintField('receipt_paper_size', value);
                  }}
                  style={inputStyle}
                >
                  <option value="80mm">80mm</option>
                  <option value="58mm">58mm</option>
                  <option value="custom">Custom</option>
                </select>
              </div>

              <div>
                <label style={labelStyle}>عرض الفاتورة px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_width_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_width_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>حجم الخط px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_font_size_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_font_size_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>هامش فوق px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_padding_top_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_padding_top_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>هامش يمين px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_padding_right_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_padding_right_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>هامش تحت px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_padding_bottom_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_padding_bottom_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={labelStyle}>هامش شمال px</label>
                <input
                  type="number"
                  value={receiptPrintSettings.receipt_padding_left_px}
                  onChange={(e) =>
                    setReceiptPrintField(
                      'receipt_padding_left_px',
                      Number(e.target.value),
                    )
                  }
                  style={inputStyle}
                />
              </div>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(59,130,246,0.10)',
                border: '1px solid rgba(59,130,246,0.25)',
                color: '#bfdbfe',
                fontWeight: 700,
                lineHeight: 1.8,
              }}
            >
              لو الطباعة بتاكل من الشمال زوّد هامش شمال. لو الفاتورة صغيرة زوّد
              عرض الفاتورة تدريجيًا.
            </div>

            <ReceiptPrintPreview
              settings={receiptPrintSettings}
              storeInfo={{
                app_name: appName,
                app_logo_url: appLogoUrl,
                store_phone: storePhone,
                store_address: storeAddress,
                store_qr_enabled: storeQrEnabled,
                store_qr_title: storeQrTitle,
                store_qr_primary_url: storeQrPrimaryUrl,
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <button
                type="button"
                onClick={() => void handleSaveReceiptPrintSettings()}
                disabled={savingReceiptPrint}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingReceiptPrint ? 0.6 : 1,
                  cursor: savingReceiptPrint ? 'not-allowed' : 'pointer',
                }}
              >
                {savingReceiptPrint
                  ? 'جاري الحفظ...'
                  : 'حفظ إعدادات طباعة الفاتورة'}
              </button>
            </div>
          </div>
        )}

        {activeTab === 'loyalty' && (
          <div
            className="glass-card settings-tab-panel settings-panel-loyalty"
            style={{
              padding: '22px',
              borderRadius: '18px',
              display: 'grid',
              gap: '18px',
              direction: 'rtl',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '14px',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <h3 style={{ margin: '0 0 6px' }}>إعدادات نقاط الولاء</h3>
                <p style={{ margin: 0, color: '#94a3b8', fontSize: '14px' }}>
                  حدد العميل يكسب كام نقطة، وقيمة النقطة عند استخدامها كخصم.
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={loyaltySettings.loyalty_enabled}
                onClick={() =>
                  setLoyaltySettings((prev) => ({
                    ...prev,
                    loyalty_enabled: !prev.loyalty_enabled,
                  }))
                }
                style={{
                  width: '54px',
                  height: '28px',
                  borderRadius: '999px',
                  border: 'none',
                  padding: '3px',
                  cursor: 'pointer',
                  background: loyaltySettings.loyalty_enabled
                    ? '#2563eb'
                    : '#64748b',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: loyaltySettings.loyalty_enabled
                    ? 'flex-end'
                    : 'flex-start',
                  transition: 'all 0.2s ease',
                }}
              >
                <span
                  style={{
                    width: '22px',
                    height: '22px',
                    borderRadius: '50%',
                    background: '#fff',
                    display: 'block',
                    boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
                  }}
                />
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                gap: '14px',
              }}
            >
              <div style={loyaltyFieldStyle}>
                <label style={labelStyle}>كل كام جنيه شراء؟</label>
                <input
                  type="number"
                  min={1}
                  value={loyaltySettings.loyalty_earn_amount}
                  onChange={(e) =>
                    setLoyaltySettings((p) => ({
                      ...p,
                      loyalty_earn_amount: Number(e.target.value),
                    }))
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>مثال: 1000 يعني كل 1000 جنيه</small>
              </div>

              <div style={loyaltyFieldStyle}>
                <label style={labelStyle}>يكسب كام نقطة؟</label>
                <input
                  type="number"
                  min={1}
                  value={loyaltySettings.loyalty_earn_points}
                  onChange={(e) =>
                    setLoyaltySettings((p) => ({
                      ...p,
                      loyalty_earn_points: Number(e.target.value),
                    }))
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>مثال: 10 نقاط لكل 1000 جنيه</small>
              </div>

              <div style={loyaltyFieldStyle}>
                <label style={labelStyle}>قيمة النقطة بالجنيه</label>
                <input
                  type="number"
                  min={0}
                  value={loyaltySettings.loyalty_point_value}
                  onChange={(e) =>
                    setLoyaltySettings((p) => ({
                      ...p,
                      loyalty_point_value: Number(e.target.value),
                    }))
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>مثال: كل نقطة = 10 جنيه خصم</small>
              </div>

              <div style={loyaltyFieldStyle}>
                <label style={labelStyle}>أقل عدد نقاط للاستخدام</label>
                <input
                  type="number"
                  min={1}
                  value={loyaltySettings.loyalty_min_redeem_points}
                  onChange={(e) =>
                    setLoyaltySettings((p) => ({
                      ...p,
                      loyalty_min_redeem_points: Number(e.target.value),
                    }))
                  }
                  style={inputStyle}
                />
                <small style={hintStyle}>
                  أقل رصيد نقاط يسمح للعميل يستخدمه كخصم
                </small>
              </div>
            </div>

            <div
              style={{
                padding: '14px',
                borderRadius: '14px',
                background: 'rgba(37,99,235,0.10)',
                border: '1px solid rgba(37,99,235,0.25)',
                color: '#bfdbfe',
                fontWeight: 700,
                lineHeight: 1.8,
              }}
            >
              مثال النظام الحالي: كل {loyaltySettings.loyalty_earn_amount} جنيه
              = {loyaltySettings.loyalty_earn_points} نقطة، وكل نقطة ={' '}
              {loyaltySettings.loyalty_point_value} جنيه خصم. أقل استخدام ={' '}
              {loyaltySettings.loyalty_min_redeem_points} نقطة.
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <button
                type="button"
                onClick={saveLoyaltySettings}
                disabled={savingLoyalty}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingLoyalty ? 0.6 : 1,
                  cursor: savingLoyalty ? 'not-allowed' : 'pointer',
                }}
              >
                {savingLoyalty ? 'جاري الحفظ...' : 'حفظ إعدادات النقاط'}
              </button>
            </div>
          </div>
        )}

        {showDeactivateModal && (
          <div
            className="theme-modal-overlay settings-deactivate-overlay"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 999999,
              background: 'rgba(0,0,0,0.65)',
              display: 'grid',
              placeItems: 'center',
              padding: '20px',
            }}
          >
            <div
              className="glass-card settings-deactivate-dialog"
              style={{
                width: 'min(460px, 100%)',
                borderRadius: '22px',
                padding: '22px',
                direction: 'rtl',
                display: 'grid',
                gap: '14px',
                border: '1px solid rgba(248,113,113,0.35)',
              }}
            >
              <h3 style={{ margin: 0, color: '#fecaca' }}>
                تأكيد إلغاء التفعيل
              </h3>

              <p
                style={{
                  margin: 0,
                  color: '#cbd5e1',
                  lineHeight: 1.8,
                  fontWeight: 700,
                }}
              >
                هل أنت متأكد إنك عايز تلغي تفعيل البرنامج؟ لو فترة التجربة
                منتهية، البرنامج هيقفل ويطلب كود تفعيل جديد.
              </p>

              <div
                style={{
                  display: 'flex',
                  gap: '10px',
                  justifyContent: 'flex-start',
                }}
              >
                <button
                  type="button"
                  onClick={handleDeactivateApp}
                  disabled={deactivatingApp}
                  style={{
                    ...dangerButtonStyle,
                    opacity: deactivatingApp ? 0.6 : 1,
                  }}
                >
                  {deactivatingApp ? 'جاري الإلغاء...' : 'تأكيد إلغاء التفعيل'}
                </button>

                <button
                  type="button"
                  onClick={() => setShowDeactivateModal(false)}
                  disabled={deactivatingApp}
                  style={{
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(255,255,255,0.06)',
                    color: '#fff',
                    borderRadius: '12px',
                    padding: '11px 16px',
                    fontWeight: 900,
                    cursor: 'pointer',
                  }}
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BarcodeItemEditor(props: {
  title: string;
  fontSize: number;
  position: BarcodeItemPosition;
  align: BarcodeItemAlign;
  onFontSizeChange: (value: number) => void;
  onPositionChange: (value: BarcodeItemPosition) => void;
  onAlignChange: (value: BarcodeItemAlign) => void;
}) {
  return (
    <div
      className="glass-card settings-barcode-item-card"
      style={{
        borderRadius: '18px',
        padding: '16px',
        display: 'grid',
        gap: '12px',
      }}
    >
      <div style={{ fontSize: '16px', fontWeight: 700 }}>{props.title}</div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns:
            'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
          gap: '12px',
        }}
      >
        <div>
          <label style={labelStyle}>حجم الخط</label>
          <input
            type="number"
            value={props.fontSize}
            onChange={(e) => props.onFontSizeChange(Number(e.target.value))}
            style={inputStyle}
          />
        </div>

        <div>
          <label style={labelStyle}>المكان</label>
          <select
            value={props.position}
            onChange={(e) =>
              props.onPositionChange(e.target.value as BarcodeItemPosition)
            }
            style={inputStyle}
          >
            <option value="top">أعلى</option>
            <option value="top-left">أعلى يسار</option>
            <option value="top-right">أعلى يمين</option>
            <option value="above_barcode">فوق الباركود</option>
            <option value="below_barcode">تحت الباركود</option>
            <option value="bottom">أسفل</option>
            <option value="bottom-left">أسفل يسار</option>
            <option value="bottom-right">أسفل يمين</option>
            <option value="hidden">إخفاء</option>
          </select>
        </div>

        <div>
          <label style={labelStyle}>المحاذاة</label>
          <select
            value={props.align}
            onChange={(e) =>
              props.onAlignChange(e.target.value as BarcodeItemAlign)
            }
            style={inputStyle}
          >
            <option value="left">يسار</option>
            <option value="center">وسط</option>
            <option value="right">يمين</option>
          </select>
        </div>
      </div>
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  marginBottom: '8px',
  color: '#cbd5e1',
  fontSize: '14px',
};

const checkboxRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  color: '#e5e7eb',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  height: '48px',
  borderRadius: '14px',
  border: '1px solid rgba(255,255,255,0.08)',
  background: 'rgba(255,255,255,0.04)',
  color: '#fff',
  padding: '0 14px',
  outline: 'none',
};

const primaryButtonStyle: React.CSSProperties = {
  border: 'none',
  height: '48px',
  borderRadius: '14px',
  background: 'linear-gradient(135deg, #2563eb, #3b82f6)',
  color: '#fff',
  fontWeight: 700,
  padding: '0 18px',
  cursor: 'pointer',
};

const loyaltyFieldStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
  padding: '14px',
  borderRadius: '14px',
  background: 'rgba(255,255,255,0.035)',
  border: '1px solid rgba(255,255,255,0.08)',
};

const hintStyle: React.CSSProperties = {
  color: '#94a3b8',
  fontSize: '12px',
  lineHeight: 1.6,
};

const dangerButtonStyle: React.CSSProperties = {
  border: '1px solid rgba(239,68,68,0.35)',
  height: '48px',
  borderRadius: '14px',
  background: 'rgba(239,68,68,0.14)',
  color: '#fca5a5',
  fontWeight: 700,
  padding: '0 18px',
  cursor: 'pointer',
};

const statCardStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
  padding: '14px',
  borderRadius: '16px',
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.08)',
  color: '#94a3b8',
  fontWeight: 800,
};

function tabButtonStyle(active: boolean): React.CSSProperties {
  return {
    border: active
      ? '1px solid rgba(96,165,250,0.55)'
      : '1px solid rgba(255,255,255,0.10)',
    minHeight: '44px',
    borderRadius: '14px',
    background: active
      ? 'linear-gradient(135deg, rgba(37,99,235,0.95), rgba(124,58,237,0.95))'
      : 'rgba(255,255,255,0.05)',
    color: '#fff',
    fontWeight: 900,
    padding: '0 18px',
    cursor: 'pointer',
    boxShadow: active ? '0 12px 26px rgba(37,99,235,0.22)' : 'none',
  };
}
