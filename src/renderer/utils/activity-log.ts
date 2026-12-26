import { formatStoreExecutionTime } from './store-time-display';
import { getPaymentMethodLabel } from './payment-method';
import { formatMoney } from '../../shared/money';
import { PERMISSION_DEFINITIONS } from '../../shared/permissions';
import {
  isSelectiveBackupSection,
  SELECTIVE_BACKUP_SECTION_LABELS,
} from '../../shared/selective-backup';

export const ACTIVITY_ACTION_LABELS: Record<string, string> = {
  auth_login_succeeded: 'تسجيل دخول',
  auth_login_failed: 'محاولة دخول فاشلة',
  admin_approval_failed: 'محاولة موافقة مدير فاشلة',
  auth_logout: 'تسجيل خروج',

  user_created: 'إضافة مستخدم',
  user_updated: 'تعديل مستخدم',
  user_permissions_updated: 'تعديل صلاحيات مستخدم',
  user_activated: 'تفعيل مستخدم',
  user_deactivated: 'تعطيل مستخدم',
  user_password_reset: 'تغيير كلمة مرور',

  salesperson_created: 'إضافة بائع',

  salesperson_updated: 'تعديل بائع',

  salesperson_activated: 'تفعيل بائع',

  salesperson_deactivated: 'تعطيل بائع',

  salesperson_target_updated: 'تعديل تارجت بائع',

  sale_created: 'إنشاء فاتورة بيع',
  sale_printed: 'طباعة نسخة فاتورة بيع',
  sale_return_printed: 'طباعة نسخة مرتجع بيع',
  sale_exchange_printed: 'طباعة نسخة استبدال بيع',
  shift_close_receipt_printed: 'طباعة نسخة إيصال إغلاق شفت',
  receipt_print_pending: 'نسخة طباعة محجوزة - لم تؤكد',
  receipt_print_failed: 'فشل إرسال نسخة للطابعة',
  sale_updated: 'تعديل فاتورة بيع',
  sale_credit_limit_overridden: 'تجاوز الحد الائتماني للعميل بموافقة المدير',
  sale_discount_limit_overridden: 'تجاوز حد خصم الكاشير بموافقة المدير',
  sale_held: 'تعليق فاتورة بيع',

  sale_hold_resumed: 'استكمال فاتورة معلقة',

  sale_hold_discarded: 'حذف فاتورة معلقة',
  sale_return_created: 'إنشاء مرتجع بيع',
  sale_cancelled: 'إلغاء فاتورة بيع',
  sale_return_updated: 'تعديل مرتجع بيع',
  sale_return_cancelled: 'إلغاء مرتجع بيع',
  sale_exchange_created: 'إنشاء استبدال بيع',
  sale_exchange_updated: 'تعديل استبدال بيع',
  sale_exchange_cancelled: 'إلغاء استبدال بيع',
  inventory_stock_adjusted: 'تسوية مخزون',
  purchase_created: 'إنشاء فاتورة شراء',
  purchase_updated: 'تعديل فاتورة شراء',
  purchase_cancelled: 'إلغاء فاتورة شراء',

  purchase_return_created: 'إنشاء مرتجع شراء',
  purchase_return_updated: 'تعديل مرتجع شراء',
  purchase_return_cancelled: 'إلغاء مرتجع شراء',

  supplier_payment_recorded: 'تسجيل دفعة مورد',
  supplier_payment_created: 'تسجيل دفعة مورد',
  supplier_payment_updated: 'تعديل دفعة مورد',
  supplier_payment_cancelled: 'إلغاء دفعة مورد',

  customer_created: 'إضافة عميل',
  customer_updated: 'تعديل عميل',
  customer_deactivated: 'تعطيل عميل',
  customer_points_adjusted: 'تعديل نقاط عميل',
  customer_payment_created: 'تسجيل دفعة عميل',
  customer_payment_updated: 'تعديل دفعة عميل',
  customer_payment_cancelled: 'إلغاء دفعة عميل',

  supplier_created: 'إضافة مورد',
  supplier_updated: 'تعديل مورد',
  supplier_deactivated: 'تعطيل مورد',

  category_created: 'إضافة تصنيف',
  category_updated: 'تعديل تصنيف',
  category_activated: 'تفعيل تصنيف',
  category_deactivated: 'تعطيل تصنيف',

  product_created: 'إضافة منتج',
  product_updated: 'تعديل منتج',
  product_activated: 'تفعيل منتج',
  product_deactivated: 'تعطيل منتج',

  variant_created: 'إضافة صنف',
  variant_updated: 'تعديل صنف',
  // ERP_PRICE_MANAGEMENT_V17
  variant_price_updated: 'تعديل سعر بيع صنف',
  variant_activated: 'تفعيل صنف',
  variant_deactivated: 'تعطيل صنف',

  promotion_created: 'إضافة عرض',
  promotion_updated: 'تعديل عرض',
  promotion_activated: 'تفعيل عرض',
  promotion_deactivated: 'تعطيل عرض',

  stock_count_created: 'إنشاء جلسة جرد',
  stock_count_item_updated: 'تعديل كمية في الجرد',
  stock_count_barcode_scanned: 'مسح باركود في الجرد',
  stock_count_approved: 'اعتماد الجرد',
  stock_count_canceled: 'إلغاء الجرد',

  cash_in: 'دخول مبلغ للخزنة',
  cash_out: 'خروج مبلغ من الخزنة',

  // دعم لأي Logs قديمة
  cash_deposit: 'إيداع خزنة',
  cash_withdraw: 'سحب خزنة',

  cash_day_closed: 'تقفيل يوم الخزنة',
  cash_day_close_updated: 'تعديل تقفيل يوم',
  cash_day_close_cancelled: 'إلغاء تقفيل يوم',
  cash_shift_clock_approved: 'اعتماد توقيت شفت مفتوح',
  cash_shift_opened: 'فتح شفت',
  cash_shift_closed: 'إغلاق شفت',
  cash_shift_force_closed: 'إغلاق طارئ لشفت بدون جرد',
  cash_shift_variance_resolved: 'معالجة فرق شفت',
  cash_movement_updated: 'تعديل حركة خزنة',
  cash_movement_cancelled: 'إلغاء حركة خزنة',
  cash_transfer_updated: 'تعديل تحويل بين الحسابات',
  cash_transfer_cancelled: 'إلغاء تحويل بين الحسابات',

  expense_created: 'إضافة مصروف',
  expense_updated: 'تعديل مصروف',
  expense_cancelled: 'إلغاء مصروف',

  liability_created: 'إضافة التزام',
  liability_updated: 'تعديل التزام',
  liability_cancelled: 'إلغاء التزام',
  liability_payment_created: 'تسجيل دفعة التزام',
  liability_payment_updated: 'تعديل دفعة التزام',
  liability_payment_cancelled: 'إلغاء دفعة التزام',

  database_backup_created: 'إنشاء نسخة احتياطية',
  database_restored: 'استرجاع نسخة احتياطية',
  database_reset: 'تصفير البرنامج',

  auto_backup_dir_changed: 'تغيير مكان النسخ الاحتياطي التلقائي',

  auto_backup_run_now: 'تشغيل النسخ الاحتياطي يدويًا',

  auto_backup_created: 'إنشاء نسخة احتياطية تلقائية',

  auto_backup_failed: 'فشل النسخ الاحتياطي التلقائي',

  barcode_print_settings_saved: 'حفظ إعدادات طباعة الباركود',

  receipt_print_settings_saved: 'حفظ إعدادات طباعة الفاتورة',

  loyalty_settings_saved: 'حفظ إعدادات نقاط الولاء',

  app_activated: 'تفعيل البرنامج',
  app_deactivated: 'إلغاء تفعيل البرنامج',
  app_logo_saved: 'تغيير لوجو البرنامج',
  app_name_saved: 'تغيير اسم البرنامج',

  store_contact_info_saved: 'تعديل بيانات المتجر',

  store_qr_settings_saved: 'تعديل إعدادات QR المتجر',

  app_theme_saved: 'تغيير مظهر البرنامج',

  cash_drawer_settings_saved: 'حفظ إعدادات درج الكاشير',

  cash_drawer_opened: 'فتح درج الكاشير',

  cash_drawer_open_failed: 'فشل فتح درج الكاشير',

  // Supplier opening balances
  supplier_opening_balance_created: 'تسجيل رصيد افتتاحي للمورد',
  supplier_opening_balance_updated: 'تعديل رصيد افتتاحي للمورد',
  supplier_opening_balance_cancelled: 'إلغاء رصيد افتتاحي للمورد',

  // Supplier advances
  supplier_advance_created: 'تسجيل دفعة مقدمة للمورد',
  supplier_advance_updated: 'تعديل دفعة مقدمة للمورد',
  supplier_advance_cancelled: 'إلغاء دفعة مقدمة للمورد',

  // Purchase orders
  purchase_order_created: 'إنشاء أمر شراء',
  purchase_order_updated: 'تعديل أمر شراء',
  purchase_order_ordered: 'تأكيد طلب أمر شراء',
  purchase_order_cancelled: 'إلغاء أمر شراء',
  purchase_order_received: 'استلام أمر شراء',

  // Security
  auth_initial_admin_created: 'إنشاء حساب المدير الأول',
  auth_recovery_requested: 'طلب استعادة حساب المدير',
  admin_password_recovered: 'استعادة كلمة مرور المدير',
  auth_password_changed: 'تغيير كلمة مرور الحساب',
  auth_auto_locked: 'قفل الجلسة تلقائيًا',
  sales_discount_limit_updated: 'تعديل حد خصم الكاشير',
  session_settings_updated: 'تعديل إعدادات الجلسة',
  financial_account_created: 'إنشاء حساب مالي',
  // ERP_FINANCE_LIFECYCLE_V23C
  financial_account_updated: 'تعديل حساب مالي',
  financial_account_enabled: 'تفعيل حساب مالي',
  financial_account_disabled: 'تعطيل حساب مالي',
  financial_account_deleted: 'حذف حساب مالي',
  payment_method_settings_updated: 'تعديل إعدادات وسائل الدفع',

  // Backups
  selective_backup_created: 'إنشاء نسخة احتياطية انتقائية',
  selective_backup_restored: 'استرجاع نسخة احتياطية انتقائية',
  database_selective_reset: 'تصفير بيانات محددة من البرنامج',

  // Shift corrections
  cash_shift_opening_count_corrected: 'تصحيح جرد افتتاح الشفت',
};

export const ACTIVITY_ACTION_OPTIONS = Object.entries(
  ACTIVITY_ACTION_LABELS,
).map(([value, label]) => ({
  value,
  label,
}));

export const ACTIVITY_ENTITY_LABELS: Record<string, string> = {
  auth: 'الدخول والأمان',

  users: 'المستخدمون',
  salespeople: 'البائعون',
  sales: 'المبيعات',
  held_sales: 'الفواتير المعلقة',
  // Logs قديمة
  sale: 'المبيعات',

  sale_returns: 'مرتجعات البيع',
  sale_exchanges: 'استبدالات البيع',
  inventory: 'المخزون',
  purchase_invoices: 'المشتريات',
  purchase_returns: 'مرتجعات الشراء',

  supplier_payment_batches: 'دفعات الموردين',
  supplier_account_credits: 'الأرصدة الدائنة للموردين',
  purchase_orders: 'أوامر الشراء',
  auth_recovery_requests: 'طلبات استعادة الحساب',
  system: 'النظام',
  customer_payment_batches: 'دفعات العملاء',

  financial_accounts: 'الحسابات المالية',
  cash_movements: 'الخزنة',
  cash_day_closings: 'تقفيل الخزنة',
  cash_shifts: 'الشفتات',
  cash_shift_variances: 'فروقات الشفتات',
  cash_drawer: 'درج الكاشير',

  expenses: 'المصروفات',

  products: 'المنتجات',
  product_variants: 'أصناف المنتجات',
  categories: 'التصنيفات',

  promotions: 'العروض',

  stock_counts: 'الجرد',

  suppliers: 'الموردون',
  customers: 'العملاء',

  store_liabilities: 'الالتزامات',

  store_liability_payments: 'دفعات الالتزامات',

  settings: 'الإعدادات',
};

export const ACTIVITY_ENTITY_OPTIONS = Object.entries(ACTIVITY_ENTITY_LABELS)
  .filter(([value]) => value !== 'sale')
  .map(([value, label]) => ({
    value,
    label,
  }));

export function getActivityActionLabel(action?: string | null) {
  const key = String(action || '').trim();

  if (!key) {
    return '—';
  }

  return ACTIVITY_ACTION_LABELS[key] || 'عملية أخرى بالنظام';
}

export function findActivityActionsByArabicName(search: string): string[] {
  const query = String(search || '').trim();

  if (!query) return [];

  return Object.entries(ACTIVITY_ACTION_LABELS)
    .filter(([, label]) => label.includes(query))
    .map(([action]) => action);
}

export function getActivityEntityLabel(entity?: string | null) {
  const key = String(entity || '').trim();

  if (!key) {
    return '—';
  }

  return ACTIVITY_ENTITY_LABELS[key] || 'قسم آخر';
}

const DETAIL_LABELS: Record<string, string> = {
  sale: 'بيانات فاتورة البيع',
  purchase: 'بيانات فاتورة الشراء',
  items: 'الأصناف',
  payments: 'تفاصيل الدفع',
  refund_payments: 'توزيع المبالغ المردودة',
  refund_payment_method: 'طريقة رد المبلغ',
  paid: 'المدفوع',
  subtotal: 'الإجمالي قبل الخصومات',
  discount_total: 'إجمالي الخصومات',
  discount_value: 'قيمة الخصم',
  promotion_discount_value: 'خصم العرض',
  exchange_discount_value: 'خصم الاستبدال',
  exchange_discount_delta: 'فرق خصم الاستبدال',
  loyalty_discount_value: 'خصم نقاط الولاء',
  normal_discount_value: 'الخصم العادي',
  unit_price: 'سعر الوحدة',
  line_total: 'إجمالي البند',
  stock: 'المخزون',
  salesperson_id: 'رقم البائع',
  salesperson_name: 'البائع',
  customer_name: 'العميل',
  supplier_name: 'المورد',
  cashier_name: 'الكاشير',
  created_at: 'تاريخ الإنشاء',
  updated_at: 'تاريخ التعديل',
  cancelled_at: 'تاريخ الإلغاء',
  cancelled_shift_id: 'شفت الإلغاء',
  cancel_reason: 'سبب الإلغاء',
  approved_by: 'رقم المدير الموافق',
  created_by: 'رقم منشئ العملية',
  opened_by: 'رقم المستخدم الذي فتح الشفت',
  opened_at: 'وقت فتح الشفت',
  exact_total_amount: 'الإجمالي قبل التقريب',
  cash_amount: 'المبلغ النقدي',
  old_cash_amount: 'المبلغ النقدي قبل التعديل',
  new_cash_amount: 'المبلغ النقدي بعد التعديل',
  rounding_adjustment: 'فرق التقريب',
  reversed_rounding_adjustment: 'فرق التقريب المعكوس',
  settle_full_balance: 'تسوية كامل الرصيد',
  settle_cash_refund: 'تسوية المبلغ المردود',
  cash_refund_amount: 'المبلغ المردود نقدًا',
  credit_amount: 'الرصيد الدائن',
  refund_mode: 'طريقة تسوية المرتجع',
  overpayment_credit: 'زيادة الدفع المرحلة للرصيد',
  remaining_overpayment_credit: 'المتبقي من زيادة الدفع',
  balance: 'الرصيد',
  supplier_balance: 'رصيد المورد',
  reversed_cash: 'النقدية المعكوسة',
  reversed_credit: 'الرصيد الدائن المعكوس',
  restored_total: 'الإجمالي المستعاد',
  restored_debt: 'المديونية المستعادة',
  cash_restored: 'النقدية المستعادة',
  purchase_order_id: 'رقم أمر الشراء',
  replacement_return_id: 'رقم المرتجع البديل',
  opening_balance_id: 'رقم الرصيد الافتتاحي',
  liability_id: 'رقم الالتزام',
  payment_id: 'رقم الدفعة',
  credit_limit: 'الحد الائتماني',
  customer_balance_before: 'رصيد العميل قبل العملية',
  additional_debt: 'المديونية الإضافية',
  projected_debt: 'المديونية المتوقعة',
  credit_limit_override_approved_by: 'رقم المدير الموافق على التجاوز',
  edited: 'فاتورة معدلة',
  month: 'الشهر',
  target_amount: 'التارجت',
  day_cash_in: 'إجمالي النقدية الداخلة',
  day_cash_out: 'إجمالي النقدية الخارجة',
  system_closing_balance: 'رصيد الإغلاق الدفتري',
  counted_closing_balance: 'رصيد الإغلاق الفعلي',
  transfer_amount: 'المبلغ المحول',
  opening_safe_transfer_amount: 'المبلغ المحول للخزنة عند الافتتاح',
  previous_business_date: 'تاريخ العمل السابق',
  business_date_gap_days: 'فرق أيام العمل',
  business_date_approved_by: 'رقم المدير الموافق على تاريخ العمل',
  previous_opening_counted: 'جرد الافتتاح السابق',
  corrected_opening_counted: 'جرد الافتتاح المصحح',
  previous_difference: 'الفرق السابق',
  new_difference: 'الفرق الجديد',
  physical_count_performed: 'تم إجراء جرد فعلي',
  stage: 'مرحلة الشفت',
  kind: 'نوع الفرق',
  resolution_type: 'نوع المعالجة',
  resolution_notes: 'ملاحظات المعالجة',
  reversal_account: 'حساب عكس الحركة',
  correction: 'بيانات التصحيح',
  reverse_movement_id: 'رقم حركة العكس',
  cash_movement_id: 'رقم حركة الخزنة',
  original_cash_movement_id: 'رقم حركة الخزنة الأصلية',
  reverse_cash_movement_id: 'رقم حركة عكس الخزنة',
  out_id: 'رقم حركة الخروج',
  in_id: 'رقم حركة الدخول',
  reverse_out_id: 'رقم عكس حركة الخروج',
  reverse_in_id: 'رقم عكس حركة الدخول',
  cancelled_ids: 'أرقام الحركات الملغاة',
  sections: 'أقسام البيانات',
  counts: 'عدد السجلات بكل قسم',
  integrity: 'سلامة الملف',
  safety_backup_size: 'حجم نسخة الأمان بالبايت',
  safety_backup_integrity: 'سلامة نسخة الأمان',
  previous_actor_id: 'رقم المستخدم السابق',
  previous_actor_name: 'اسم المستخدم السابق',
  previous_actor_username: 'اسم الدخول السابق',
  users_require_password_reset: 'حسابات تتطلب تعيين كلمة مرور',
  stock_units_restored: 'وحدات المخزون المستعادة',
  request_id: 'رقم طلب الاسترجاع',
  device_code: 'كود الجهاز',
  expires_at: 'تاريخ انتهاء الصلاحية',
  method: 'الطريقة',
  copy_number: 'رقم النسخة',
  requires_password_change: 'يتطلب تغيير كلمة المرور',
  must_change_password: 'يتطلب تغيير كلمة المرور',
  requires_change: 'يتطلب التغيير',
  auto_lock_enabled: 'القفل التلقائي',
  idle_minutes: 'مدة الخمول بالدقائق',
  permissions: 'الصلاحيات',
  id: 'الرقم',
  action: 'العملية',
  entity: 'القسم',
  entity_id: 'رقم المرجع',

  name: 'الاسم',
  username: 'اسم المستخدم',
  phone: 'الهاتف',
  email: 'البريد الإلكتروني',
  address: 'العنوان',
  role: 'الصلاحية',

  title: 'العنوان',
  description: 'الوصف',
  message: 'التفاصيل',
  notes: 'ملاحظات',
  reason: 'السبب',
  error: 'الخطأ',

  type: 'النوع',
  direction: 'الاتجاه',
  status: 'الحالة',
  payment_status: 'حالة الدفع',

  payment_method: 'طريقة الدفع',
  from_account: 'من حساب',
  to_account: 'إلى حساب',
  target_account: 'الحساب المستهدف',

  amount: 'المبلغ',
  old_amount: 'المبلغ القديم',
  new_amount: 'المبلغ الجديد',
  cancelled_amount: 'المبلغ الملغي',

  grand_total: 'الإجمالي',
  total_amount: 'الإجمالي',
  paid_amount: 'المدفوع',
  remaining_amount: 'المتبقي',
  remaining_after: 'المتبقي بعد العملية',

  refund_amount: 'المبلغ المردود',
  refunded_amount: 'المبلغ المردود',
  removed_debt: 'المديونية المحذوفة',

  reversed_total: 'الإجمالي المعكوس',
  reversed_paid: 'المدفوع المعكوس',
  reversed_remaining: 'المتبقي المعكوس',

  customer_id: 'رقم العميل',
  supplier_id: 'رقم المورد',
  purchase_id: 'رقم فاتورة الشراء',
  sale_id: 'رقم فاتورة البيع',
  original_sale_id: 'رقم الفاتورة الأصلية',

  return_id: 'رقم المرتجع',
  return_code: 'كود المرتجع',
  exchange_code: 'كود الاستبدال',

  product_id: 'رقم المنتج',
  variant_id: 'رقم الصنف',
  item_id: 'رقم البند',
  user_id: 'رقم المستخدم',

  product_name: 'المنتج',
  barcode: 'الباركود',
  size: 'المقاس',
  color: 'اللون',

  category: 'التصنيف',
  category_id: 'رقم التصنيف',
  categoryId: 'رقم التصنيف',

  quantity: 'الكمية',
  actual_stock: 'الكمية الفعلية',
  old_stock: 'المخزون القديم',
  new_stock: 'المخزون الجديد',
  diff: 'الفرق',

  items_count: 'عدد الأصناف',
  variants_count: 'عدد الأصناف',

  buy_price: 'سعر الشراء',
  sell_price: 'سعر البيع',
  discount_price: 'سعر الخصم',
  min_stock: 'الحد الأدنى للمخزون',
  opening_qty: 'الكمية الافتتاحية',

  session_id: 'رقم جلسة الجرد',

  changed_items: 'أصناف تم تعديلها',
  shortage_items: 'أصناف بها عجز',
  surplus_items: 'أصناف بها زيادة',

  total_shortage_qty: 'إجمالي العجز',
  total_surplus_qty: 'إجمالي الزيادة',

  buy_difference_value: 'قيمة فرق الشراء',

  sell_difference_value: 'قيمة فرق البيع',

  promotion_group_id: 'مجموعة العرض',

  old_group_total: 'قيمة المجموعة قبل الاستبدال',

  new_group_total: 'قيمة المجموعة بعد الاستبدال',

  difference_amount: 'فرق صافي الفاتورة',

  amount_to_collect: 'المبلغ المطلوب تحصيله',

  amount_to_refund: 'المبلغ المطلوب رده',

  debt_reduction_amount: 'تخفيض المديونية',

  cash_refunded: 'المبلغ المردود',

  cash_collected: 'المبلغ المحصل',

  debt_restored: 'المديونية المعادة',

  loyalty_balance_reversed: 'تغير رصيد النقاط',

  loyalty_points_reversed: 'النقاط الملغاة',

  points: 'النقاط',

  before: 'قبل التعديل',
  after: 'بعد التعديل',

  is_active: 'الحالة',
  enabled: 'مفعل',

  due_date: 'تاريخ الاستحقاق',
  party_name: 'الجهة أو الشخص',

  initial_paid: 'الدفعة المبدئية',

  business_date: 'تاريخ العملية',

  opening_drawer_balance: 'رصيد الدرج الافتتاحي',

  counted_amount: 'المبلغ الفعلي',

  carry_over_amount: 'المبلغ المرحل',

  printer_name: 'اسم الطابعة',

  auto_open_cash_sale: 'فتح الدرج تلقائيًا',

  path: 'المسار',

  restored_from: 'تم الاسترجاع من',

  safety_backup: 'نسخة الأمان',

  file_name: 'اسم الملف',
  has_logo: 'يوجد لوجو',

  theme: 'المظهر',

  store_qr_enabled: 'QR المتجر مفعل',

  store_qr_title: 'عنوان QR',

  store_qr_primary_url: 'رابط QR',

  scope_type: 'نطاق العرض',
  buy_qty: 'كمية الشراء',
  free_qty: 'الكمية المجانية',

  discount_type: 'نوع الخصم',
  value: 'القيمة',

  allocations: 'توزيعات الدفعة',

  replacement_batch_id: 'رقم الدفعة البديلة',

  source: 'المصدر',

  success: 'النتيجة',

  backup: 'بيانات النسخة الاحتياطية',
  info: 'معلومات إضافية',

  shift_id: 'رقم الشفت',
  previous_shift_id: 'رقم الشفت السابق',
  expected_opening_amount: 'رصيد الافتتاح المتوقع',
  opening_counted_amount: 'رصيد الافتتاح الفعلي',
  opening_difference: 'فرق الافتتاح',
  account_reconciliation_amount: 'تسوية رصيد الدرج',
  expected_closing_amount: 'رصيد الإغلاق المتوقع',
  closing_counted_amount: 'رصيد الإغلاق الفعلي',
  closing_difference: 'فرق الإغلاق',
  left_for_next_shift: 'المبلغ المتروك للشفت التالي',
  safe_transfer_amount: 'المبلغ المورد للخزنة الآمنة',
  closing_variance_id: 'رقم فرق الإغلاق',
  closed_by: 'تم الإغلاق بواسطة',
  closed_at: 'تاريخ الإغلاق',
  close_reason: 'سبب الإغلاق',
  credit_days: 'مدة الائتمان بالأيام',
  category_name: 'التصنيف',
  has_image: 'يوجد صورة للمنتج',
  products: 'المنتجات المرتبطة بالعرض',
  product_ids: 'أرقام المنتجات',
  duration_hours: 'مدة العرض بالساعات',
  ends_at: 'موعد انتهاء العرض',
  effective_permissions: 'الصلاحيات الفعلية',
  return_value: 'إجمالي قيمة المرتجع',
  restored_items: 'عدد الأصناف المستعادة',
  original_sale_item_id: 'رقم بند البيع الأصلي',
  purchase_item_id: 'رقم بند الشراء',
  old_variant_id: 'رقم الصنف القديم',
  new_variant_id: 'رقم الصنف الجديد',
  old_product_name: 'المنتج القديم',
  new_product_name: 'المنتج الجديد',
  old_barcode: 'الباركود القديم',
  new_barcode: 'الباركود الجديد',
  old_size: 'المقاس القديم',
  new_size: 'المقاس الجديد',
  old_color: 'اللون القديم',
  new_color: 'اللون الجديد',
  old_unit_price: 'سعر الوحدة القديم',
  new_unit_price: 'سعر الوحدة الجديد',
  old_list_unit_price: 'السعر الأساسي القديم',
  new_list_unit_price: 'السعر الأساسي الجديد',
  list_unit_price: 'السعر الأساسي للوحدة',
  product_discount_value: 'خصم المنتج',
  unit_cost: 'تكلفة الوحدة',
  previous_buy_price: 'سعر الشراء السابق',
  is_gift: 'قطعة هدية',
  old_is_gift: 'الصنف القديم هدية',
  new_is_gift: 'الصنف الجديد هدية',
  discount_input: 'قيمة الخصم المدخلة',
  promotion_name: 'اسم العرض',
  loyalty_points_earned: 'النقاط المكتسبة',
  loyalty_points_redeemed: 'النقاط المستخدمة',
  loyalty_earned_points_adjustment: 'تعديل النقاط المكتسبة',
  loyalty_redeemed_points_adjustment: 'تعديل النقاط المستخدمة',
  loyalty_balance_adjustment: 'تغير رصيد نقاط الولاء',
  remaining_supplier_balance: 'رصيد المورد المتبقي',
  sub_total: 'الإجمالي قبل الخصم',
  list_sub_total: 'الإجمالي بالأسعار الأساسية',
  change_amount: 'الباقي للعميل',
  payment: 'بيانات الدفعة',
  order: 'بيانات أمر الشراء',
  cancelled_cash_amount: 'النقدية المستعادة عند الإلغاء',
  cancelled_rounding_adjustment: 'فرق التقريب الملغي',
  reapplied_supplier_credit: 'رصيد المورد الدائن المعاد استخدامه',
  ordered_at: 'تاريخ اعتماد أمر الشراء',
  ordered_by: 'رقم المستخدم الذي اعتمد الأمر',
  received_at: 'تاريخ الاستلام',
  received_by: 'رقم المستخدم المستلم',
  cancelled_by: 'رقم المستخدم الذي ألغى العملية',
  created_by_name: 'منشئ العملية',
  current_product_name: 'اسم المنتج الحالي',
  current_barcode: 'الباركود الحالي',
  current_size: 'المقاس الحالي',
  current_color: 'اللون الحالي',
  preserved_admin: 'حساب المدير المحتفظ به',
  source_size: 'حجم الملف الأصلي بالبايت',
  current_buy_price: 'سعر الشراء الحالي',
  current_inventory_value: 'قيمة المخزون الحالية',
  inventory_cost: 'تكلفة المخزون',
  cost_adjustment: 'تسوية التكلفة',
  cost_value: 'قيمة التكلفة',
  old_cost_value: 'قيمة التكلفة السابقة',
  new_cost_value: 'قيمة التكلفة الجديدة',
};

const MONEY_KEYS = new Set([
  // CORRECTION_AUDIT_MONEY_V2
  'previous_cash_refund',
  'new_cash_refund',
  'previous_cash_collection',
  'new_cash_collection',
  'previous_debt',
  'new_debt',
  'amount',
  'old_amount',
  'new_amount',
  'cancelled_amount',
  'grand_total',
  'total_amount',
  'paid_amount',
  'remaining_amount',
  'remaining_after',
  'refund_amount',
  'refunded_amount',
  'removed_debt',
  'reversed_total',
  'reversed_paid',
  'reversed_remaining',
  'old_group_total',
  'new_group_total',
  'difference_amount',
  'amount_to_collect',
  'amount_to_refund',
  'debt_reduction_amount',
  'cash_refunded',
  'cash_collected',
  'debt_restored',
  'buy_difference_value',
  'sell_difference_value',
  'initial_paid',
  'opening_drawer_balance',
  'counted_amount',
  'carry_over_amount',
  'expected_opening_amount',
  'opening_counted_amount',
  'opening_difference',
  'account_reconciliation_amount',
  'expected_closing_amount',
  'closing_counted_amount',
  'closing_difference',
  'left_for_next_shift',
  'safe_transfer_amount',
  'paid',
  'subtotal',
  'discount_total',
  'promotion_discount_value',
  'exchange_discount_value',
  'exchange_discount_delta',
  'loyalty_discount_value',
  'normal_discount_value',
  'unit_price',
  'line_total',
  'buy_price',
  'sell_price',
  'discount_price',
  'exact_total_amount',
  'cash_amount',
  'old_cash_amount',
  'new_cash_amount',
  'rounding_adjustment',
  'reversed_rounding_adjustment',
  'cash_refund_amount',
  'credit_amount',
  'overpayment_credit',
  'remaining_overpayment_credit',
  'balance',
  'supplier_balance',
  'reversed_cash',
  'reversed_credit',
  'restored_total',
  'restored_debt',
  'cash_restored',
  'credit_limit',
  'customer_balance_before',
  'additional_debt',
  'projected_debt',
  'target_amount',
  'day_cash_in',
  'day_cash_out',
  'system_closing_balance',
  'counted_closing_balance',
  'transfer_amount',
  'opening_safe_transfer_amount',
  'previous_opening_counted',
  'corrected_opening_counted',
  'previous_difference',
  'new_difference',
  'return_value',
  'old_unit_price',
  'new_unit_price',
  'old_list_unit_price',
  'new_list_unit_price',
  'list_unit_price',
  'product_discount_value',
  'unit_cost',
  'previous_buy_price',
  'remaining_supplier_balance',
  'sub_total',
  'list_sub_total',
  'change_amount',
  'cancelled_cash_amount',
  'cancelled_rounding_adjustment',
]);

const STATUS_LABELS: Record<string, string> = {
  open: 'مفتوح',
  paid: 'مسدد',
  partial: 'مدفوع جزئيًا',
  unpaid: 'غير مدفوع',
  cancelled: 'ملغي',
  canceled: 'ملغي',
  approved: 'معتمد',
  active: 'فعال',
  inactive: 'غير فعال',
  closed: 'مغلق',
  pending: 'قيد المراجعة',
  resolved: 'تمت المعالجة',
  draft: 'مسودة',
  ordered: 'تم الاعتماد',
  received: 'تم الاستلام',
};

const TYPE_LABELS: Record<string, string> = {
  sale: 'بيع',
  sale_return: 'مرتجع بيع',
  sale_exchange: 'استبدال بيع',

  purchase_return: 'مرتجع شراء',

  customer_payment: 'دفعة عميل',
  supplier_payment: 'دفعة مورد',
  liability_payment: 'دفعة التزام',

  expense: 'مصروف',
  withdraw: 'سحب',
  deposit: 'إيداع',
  transfer: 'تحويل',
  shift_adjustment: 'تسوية رصيد شفت',
  percentage: 'نسبة مئوية',
  percent: 'نسبة مئوية',
  fixed: 'مبلغ ثابت',
  amount: 'مبلغ ثابت',

  buy_x_get_y: 'اشتري وخد',
  fixed_per_item: 'خصم مبلغ ثابت لكل قطعة',
  fixed_invoice: 'خصم مبلغ ثابت على الفاتورة',
};

const SCOPE_LABELS: Record<string, string> = {
  all: 'الكل',
  category: 'تصنيف',
  products: 'منتجات محددة',
};

const REASON_LABELS: Record<string, string> = {
  manual: 'يدوي',
  sale: 'فاتورة بيع',
  test: 'اختبار',
  startup: 'عند تشغيل البرنامج',
  hourly: 'نسخ دوري',
  shutdown: 'عند إغلاق البرنامج',
};

const SOURCE_LABELS: Record<string, string> = {
  sale: 'شاشة البيع',
  history: 'السجل',
  shift_close: 'شاشة إغلاق الشفت',
  exact: 'محفوظ من وقت العملية',
  manual: 'يدوي',
  startup: 'تشغيل البرنامج',
  hourly: 'نسخ دوري',
  shutdown: 'إغلاق البرنامج',
};

const PRIVATE_DETAIL_KEYS = new Set([
  'password',
  'old_password',
  'new_password',
  'password_hash',
  'password_salt',
  'confirm_password',
  'admin_password',
  'recovery_code',
  'activation_code',
  'activation_token',
  'private_key',
  'access_token',
  'refresh_token',
  'secret',
]);

/* CORRECTION_AUDIT_LABELS_V2 */
const CORRECTION_AUDIT_LABELS: Record<string, string> = {
  previous_id: 'رقم العملية قبل التعديل',
  replacement_id: 'رقم العملية المعدلة',
  previous_account: 'الحساب المالي قبل التعديل',
  new_account: 'الحساب المالي بعد التعديل',
  previous_cash_refund: 'المبلغ المردود قبل التعديل',
  new_cash_refund: 'المبلغ المردود بعد التعديل',
  previous_cash_collection: 'المبلغ المحصل قبل التعديل',
  new_cash_collection: 'المبلغ المحصل بعد التعديل',
  previous_debt: 'خفض مديونية العميل قبل التعديل',
  new_debt: 'خفض مديونية العميل بعد التعديل',
  before_items: 'الأصناف قبل التعديل',
  after_items: 'الأصناف بعد التعديل',
  before: 'البيانات قبل التعديل',
  after: 'البيانات بعد التعديل',
  original_sale_id: 'رقم فاتورة البيع الأصلية',
  sale_id: 'رقم فاتورة البيع',
  sale_item_id: 'رقم بند الفاتورة',
  product_id: 'رقم المنتج',
  product_name: 'اسم المنتج',
  variant_id: 'رقم الصنف',
  barcode: 'الباركود',
  size: 'المقاس',
  color: 'اللون',
  quantity: 'الكمية',
  edit_reason: 'سبب التعديل',
  exchange_id: 'رقم الاستبدال',
  return_id: 'رقم المرتجع',
  approved_by_name: 'اسم المدير المعتمد',
  cancelled_shift_id: 'شفت إلغاء النسخة القديمة',
};
function getDetailLabel(key: string): string {
  if (Object.prototype.hasOwnProperty.call(CORRECTION_AUDIT_LABELS, key)) {
    return CORRECTION_AUDIT_LABELS[key];
  }
  if (Object.prototype.hasOwnProperty.call(DETAIL_LABELS, key)) {
    return DETAIL_LABELS[key];
  }

  if (isSelectiveBackupSection(key)) {
    return SELECTIVE_BACKUP_SECTION_LABELS[key];
  }

  return 'حقل غير مترجم (' + key + ')';
}

function getDisplayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }

  const text = String(value);

  const permission = PERMISSION_DEFINITIONS.find((item) => item.key === text);

  if (permission) {
    return permission.label;
  }

  if (isSelectiveBackupSection(text)) {
    return SELECTIVE_BACKUP_SECTION_LABELS[text];
  }

  return text;
}

function formatExpandedDetail(value: unknown, depth = 0): string {
  const indent = '  '.repeat(depth);

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return indent + 'لا يوجد';
    }

    return value
      .map((entry, index) => {
        const label = indent + (index + 1) + '.';

        if (entry && typeof entry === 'object') {
          return label + '\n' + formatExpandedDetail(entry, depth + 1);
        }

        return label + ' ' + getDisplayValue(entry);
      })
      .join('\n');
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([key]) => !PRIVATE_DETAIL_KEYS.has(key.toLowerCase()),
    );

    return (
      entries
        .map(([key, entry]) => {
          const label = indent + getDetailLabel(key);

          if (entry && typeof entry === 'object') {
            return label + ':\n' + formatExpandedDetail(entry, depth + 1);
          }

          if (entry === null || entry === undefined || entry === '') {
            return label + ': —';
          }

          return (
            label +
            ': ' +
            formatDetailValue(key, entry, value as Record<string, unknown>)
          );
        })
        .join('\n') || indent + 'لا توجد تفاصيل إضافية مسجلة'
    );
  }

  return indent + getDisplayValue(value);
}

function formatFinancialAccountAudit(
  value: unknown,
  expanded: boolean,
): string | null {
  if (!value || typeof value !== 'object') return null;
  const root = value as Record<string, unknown>;
  const asAccount = (item: unknown) => {
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    return typeof row.code === 'string' &&
      typeof row.name === 'string' &&
      typeof row.is_system === 'boolean'
      ? row
      : null;
  };
  const before = asAccount(root.before);
  const after = asAccount(root.after);
  if (!before && !after) return null;
  const row = after ?? before!;
  const fields = [
    ['name', 'اسم الحساب'],
    ['payment_enabled', 'الحالة'],
    ['cashier_enabled', 'الصلاحية'],
    ['transfer_fee', 'الرسوم'],
  ] as const;
  const fee = (raw: unknown) => {
    const r =
      raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (!Number(r.percent) && !Number(r.fixed) && !Number(r.min))
      return 'بدون رسوم';
    return [
      Number(r.percent) ? String(r.percent) + '%' : '',
      Number(r.fixed) ? 'ثابت ' + moneyValue(r.fixed) : '',
      Number(r.min) ? 'أدنى ' + moneyValue(r.min) : '',
      r.max !== null && r.max !== undefined ? 'أقصى ' + moneyValue(r.max) : '',
    ]
      .filter(Boolean)
      .join(' / ');
  };
  const display = (key: string, r: Record<string, unknown>) => {
    if (key === 'payment_enabled') return r[key] ? 'مفعل' : 'معطل';
    if (key === 'cashier_enabled')
      return r[key] ? 'المدير والكاشير' : 'المدير فقط';
    if (key === 'transfer_fee') return fee(r[key]);
    return String(r[key] ?? '—');
  };
  const details = fields.flatMap(([key, label]) => {
    if (before && after) {
      const a = display(key, before),
        b = display(key, after);
      return a === b ? [] : [label + ': ' + a + ' ← ' + b];
    }
    return [label + ': ' + display(key, row)];
  });
  return ['الحساب: ' + String(row.name), ...details].join(
    expanded ? '\n' : ' • ',
  );
}
export function formatActivityDetails(value?: string | null, expanded = false) {
  if (!value) {
    return '—';
  }

  try {
    const parsed = JSON.parse(value);
    const financial = formatFinancialAccountAudit(parsed, expanded);
    if (financial !== null) return financial;

    if (expanded) {
      return formatExpandedDetail(parsed);
    }

    if (Array.isArray(parsed)) {
      return `${parsed.length} عنصر`;
    }

    if (!parsed || typeof parsed !== 'object') {
      return String(parsed ?? value);
    }

    return formatDetailObject(parsed as Record<string, unknown>);
  } catch {
    return String(value);
  }
}

function formatDetailObject(parsed: Record<string, unknown>) {
  const parts = Object.entries(parsed)
    .filter(
      ([key, value]) =>
        !PRIVATE_DETAIL_KEYS.has(key.toLowerCase()) &&
        value !== null &&
        value !== undefined &&
        value !== '',
    )
    .map(([key, value]) => {
      const label = getDetailLabel(key);

      return `${label}: ${formatDetailValue(key, value, parsed)}`;
    });

  return parts.join(' • ') || '—';
}

function formatDetailValue(
  key: string,
  value: unknown,
  context?: Record<string, unknown>,
): string {
  const discountKind =
    key === 'value'
      ? context?.type
      : key === 'discount_input'
        ? context?.discount_type
        : undefined;

  if (
    discountKind &&
    (typeof value === 'number' || typeof value === 'string') &&
    String(value).trim() !== '' &&
    Number.isFinite(Number(value))
  ) {
    if (discountKind === 'percent' || discountKind === 'percentage') {
      return String(Number(value)) + '%';
    }

    if (
      discountKind === 'amount' ||
      discountKind === 'fixed' ||
      discountKind === 'fixed_per_item' ||
      discountKind === 'fixed_invoice'
    ) {
      return moneyValue(value);
    }
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? `${value.length} عنصر` : 'لا يوجد';
  }

  if (value && typeof value === 'object') {
    return formatDetailObject(value as Record<string, unknown>);
  }

  if (typeof value === 'boolean') {
    return value ? 'نعم' : 'لا';
  }

  if (
    MONEY_KEYS.has(key) &&
    (typeof value === 'number' || typeof value === 'string') &&
    String(value).trim() !== '' &&
    Number.isFinite(Number(value))
  ) {
    return moneyValue(value);
  }

  if (key === 'ends_at' && typeof value === 'number') {
    const date = new Date(value);

    if (Number.isFinite(date.getTime())) {
      return formatStoreExecutionTime(date.toISOString());
    }
  }

  const text = String(value ?? '');

  if (
    key === 'payment_method' ||
    key === 'from_account' ||
    key === 'to_account' ||
    key === 'target_account' ||
    key === 'refund_payment_method' ||
    key === 'reversal_account' ||
    key === 'previous_account' ||
    key === 'new_account'
  ) {
    return getPaymentMethodLabel(text);
  }

  if (key === 'action') {
    return getActivityActionLabel(text);
  }

  if (key === 'entity') {
    return getActivityEntityLabel(text);
  }

  if (key === 'role') {
    if (text === 'admin') {
      return 'مدير';
    }

    if (text === 'cashier') {
      return 'كاشير';
    }
  }

  if (key === 'direction') {
    if (text === 'in') {
      return 'داخل';
    }

    if (text === 'out') {
      return 'خارج';
    }
  }

  if (key === 'status' || key === 'payment_status') {
    return STATUS_LABELS[text] || text;
  }

  if (key === 'type') {
    return TYPE_LABELS[text] || text;
  }

  if (key === 'scope_type') {
    return SCOPE_LABELS[text] || text;
  }

  if (key === 'reason') {
    return REASON_LABELS[text] || text;
  }

  if (key === 'source') {
    return SOURCE_LABELS[text] || text;
  }

  if (key === 'discount_type') {
    if (text === 'percent') {
      return 'نسبة مئوية';
    }

    if (text === 'amount') {
      return 'مبلغ ثابت';
    }
  }

  if (key === 'is_gift' || key === 'old_is_gift' || key === 'new_is_gift') {
    if (text === '1') return 'نعم';
    if (text === '0') return 'لا';
  }

  if (key === 'stage') {
    if (text === 'opening') return 'الافتتاح';
    if (text === 'closing') return 'الإغلاق';
  }

  if (key === 'kind') {
    if (text === 'shortage') return 'عجز';
    if (text === 'surplus') return 'زيادة';
  }

  if (key === 'method' && text === 'support_signed_recovery') {
    return 'استرجاع بكود موقع من الدعم';
  }

  if (key === 'integrity' || key === 'safety_backup_integrity') {
    if (text === 'ok') return 'سليم';
  }

  if (key === 'theme') {
    if (text === 'dark') {
      return 'داكن';
    }

    if (text === 'light') {
      return 'فاتح';
    }
  }

  if (
    key === 'is_active' ||
    key === 'enabled' ||
    key === 'has_image' ||
    key.endsWith('_enabled')
  ) {
    if (text === '1') {
      return 'نعم';
    }

    if (text === '0') {
      return 'لا';
    }
  }

  return getDisplayValue(value);
}

function moneyValue(value: unknown) {
  return formatMoney(value);
}
