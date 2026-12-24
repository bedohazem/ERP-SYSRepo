import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth.store';
import { useAppStore } from '../../store/app.store';
import ShiftHeaderControl from '../shifts/ShiftHeaderControl';
import type { PermissionKey } from '../../../shared/permissions';
import {
  isSessionIdleMinutes,
  type SessionSettings,
} from '../../../shared/session-settings';
import { hasUserPermission } from '../../utils/permissions';

type AppTheme = 'dark' | 'light';

const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;

function applyAppTheme(theme?: AppTheme) {
  document.documentElement.setAttribute(
    'data-theme',
    theme === 'light' ? 'light' : 'dark',
  );
}

type Role = 'admin' | 'cashier';

type MenuItem = {
  to: string;
  label: string;
  icon: string;
  title: string;

  roles?: Role[];

  permission?: PermissionKey;
};

const menuItems: MenuItem[] = [
  {
    to: '/dashboard',
    label: 'الرئيسية',
    icon: '🏠',
    title: 'الرئيسية',
    permission: 'dashboard.view',
  },
  {
    to: '/sales',
    label: 'المبيعات',
    icon: '🧾',
    title: 'المبيعات',
    permission: 'sales.use',
  },
  {
    to: '/invoices',
    label: 'سجل الفواتير',
    icon: '📄',
    title: 'سجل الفواتير',
    permission: 'sales.history',
  },
  {
    to: '/products',
    label: 'المنتجات',
    icon: '👕',
    title: 'المنتجات',
    permission: 'products.manage',
  },
  // ERP_PRICE_MANAGEMENT_V17
  {
    to: '/prices',
    label: 'الأسعار',
    icon: '🏷️',
    title: 'إدارة أسعار البيع',
    permission: 'products.manage',
  },
  {
    to: '/promotions',
    label: 'العروض',
    icon: '🎁',
    title: 'العروض والخصومات',
    permission: 'promotions.manage',
  },
  {
    to: '/inventory',
    label: 'المخزون',
    icon: '📦',
    title: 'المخزون',
    permission: 'inventory.view',
  },
  {
    to: '/stock-count',
    label: 'الجرد',
    icon: '🧮',
    title: 'الجرد',
    permission: 'stock_count.view',
  },
  {
    to: '/customers',
    label: 'العملاء',
    icon: '👤',
    title: 'العملاء',
    permission: 'customers.view',
  },
  {
    to: '/suppliers',
    label: 'الموردين',
    icon: '🚚',
    title: 'الموردين',
    permission: 'suppliers.manage',
  },
  {
    to: '/purchases',
    label: 'فواتير الشراء',
    icon: '🛒',
    title: 'فواتير الشراء',
    permission: 'purchases.manage',
  },
  {
    to: '/purchase-history',
    label: 'سجل الشراء',
    icon: '📑',
    title: 'سجل الشراء',
    permission: 'purchases.manage',
  },

  /*
   * Users تفضل True Admin Only.
   */
  {
    to: '/users',
    label: 'المستخدمين',
    icon: '👥',
    title: 'المستخدمين',
    roles: ['admin'],
  },

  {
    to: '/salespeople',

    label: 'البائعين',

    icon: '🎯',

    title: 'البائعين والتارجت',

    roles: ['admin'],
  },

  {
    to: '/reports',
    label: 'التقارير',
    icon: '📊',
    title: 'التقارير',
    permission: 'reports.view',
  },
  {
    to: '/liabilities',
    label: 'الالتزامات',
    icon: '📌',
    title: 'التزامات المحل',
    permission: 'liabilities.manage',
  },
  {
    to: '/expenses',
    label: 'المصروفات',
    icon: '💳',
    title: 'المصروفات',
    permission: 'expenses.view',
  },
  {
    to: '/cash',
    label: 'الخزنة',
    icon: '💵',
    title: 'الخزنة',
    permission: 'cash.manage',
  },
  {
    to: '/shifts',
    label: 'إدارة الشفتات',
    icon: '🕒',
    title: 'إدارة الشفتات',
    permission: 'shifts.manage',
  },
  {
    to: '/activity',
    label: 'سجل العمليات',
    icon: '🕘',
    title: 'سجل العمليات',
    permission: 'activity.view',
  },

  /*
   * Settings True Admin Only.
   */
  {
    to: '/settings',
    label: 'الإعدادات',
    icon: '⚙️',
    title: 'الإعدادات',
    roles: ['admin'],
  },

  {
    to: '/about',
    label: 'الدعم',
    icon: 'ℹ️',
    title: 'عن البرنامج والدعم',
    permission: 'about.view',
  },
];

function normalizeEscapeLabel(value?: string | null) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isVisiblePopupElement(element: HTMLElement) {
  const style = window.getComputedStyle(element);

  return (
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    element.getClientRects().length > 0
  );
}

function getTopVisiblePopup(selector: string) {
  const elements = Array.from(
    document.querySelectorAll<HTMLElement>(selector),
  ).filter(isVisiblePopupElement);

  let selected: HTMLElement | null = null;
  let selectedZIndex = Number.NEGATIVE_INFINITY;

  elements.forEach((element) => {
    const rawZIndex = Number.parseInt(
      window.getComputedStyle(element).zIndex,
      10,
    );

    const zIndex = Number.isFinite(rawZIndex) ? rawZIndex : 0;

    if (!selected || zIndex >= selectedZIndex) {
      selected = element;
      selectedZIndex = zIndex;
    }
  });

  return selected;
}

function findEscapeCloseButton(root: HTMLElement) {
  const buttons = Array.from(
    root.querySelectorAll<HTMLButtonElement>('button'),
  ).filter((button) => !button.disabled);

  // الأولوية لزر إغلاق حقيقي أو X
  const closeButton = buttons.find((button) => {
    if (button.dataset.escapeClose === 'true') {
      return true;
    }

    const text = normalizeEscapeLabel(button.textContent);
    const ariaLabel = normalizeEscapeLabel(button.getAttribute('aria-label'));
    const title = normalizeEscapeLabel(button.getAttribute('title'));

    return (
      text === '×' ||
      text === '✕' ||
      text === '✖' ||
      text === 'إغلاق' ||
      text === 'اغلاق' ||
      text.toLowerCase() === 'close' ||
      /^(إغلاق|اغلاق)(?:\s|$)/.test(text) ||
      /(إغلاق|اغلاق|close)/i.test(ariaLabel) ||
      /(إغلاق|اغلاق|close)/i.test(title)
    );
  });

  if (closeButton) {
    return closeButton;
  }

  // لو مفيش زر إغلاق، نستخدم زر الإلغاء
  return (
    buttons.find((button) => {
      const text = normalizeEscapeLabel(button.textContent);

      return (
        text === 'إلغاء' ||
        text === 'الغاء' ||
        text === 'رجوع' ||
        text === 'عودة' ||
        text.toLowerCase() === 'cancel'
      );
    }) || null
  );
}

export default function AppShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const lockSession = useAuthStore((s) => s.lock);
  const setPermissions = useAuthStore((s) => s.setPermissions);
  const navigate = useNavigate();
  const location = useLocation();

  const { sidebarOpen, toggleSidebar } = useAppStore();

  const [pageStickyEnabled, setPageStickyEnabled] = useState(() => {
    return (
      localStorage.getItem(`erp_page_sticky:${location.pathname}`) !== 'false'
    );
  });

  useEffect(() => {
    setPageStickyEnabled(
      localStorage.getItem(`erp_page_sticky:${location.pathname}`) !== 'false',
    );
  }, [location.pathname]);

  useEffect(() => {
    if (!user?.id) return;

    let idleTimer: number | undefined;
    let lastServerTouchAt = Number.NEGATIVE_INFINITY;
    let lastActivityAt = performance.now();

    let idleEnabled = true;
    let idleTimeoutMs = 15 * 60 * 1000;

    let locking = false;
    let disposed = false;

    async function lockNow() {
      if (locking || disposed) return;

      locking = true;

      try {
        await lockSession();
      } finally {
        if (!disposed) {
          navigate('/?locked=1', { replace: true });
        }
      }
    }

    function scheduleIdleLock() {
      if (idleTimer !== undefined) {
        window.clearTimeout(idleTimer);
        idleTimer = undefined;
      }

      if (!idleEnabled || locking || disposed) return;

      const elapsed = performance.now() - lastActivityAt;
      const remaining = idleTimeoutMs - elapsed;

      if (remaining <= 0) {
        void lockNow();
        return;
      }

      idleTimer = window.setTimeout(() => {
        idleTimer = undefined;
        scheduleIdleLock();
      }, Math.ceil(remaining));
    }

    function applySessionPolicy(enabled: boolean, seconds: number) {
      if (!Number.isFinite(seconds) || seconds < 60 || seconds > 24 * 60 * 60) {
        return;
      }

      idleEnabled = enabled;
      idleTimeoutMs = seconds * 1000;

      scheduleIdleLock();
    }

    function touchServer() {
      const now = performance.now();

      if (now - lastServerTouchAt < SESSION_TOUCH_INTERVAL_MS) {
        return;
      }

      lastServerTouchAt = now;

      void window.api
        .touchAuthSession()
        .then((result) => {
          if (disposed || locking) return;

          if (!result.success) {
            void lockNow();
            return;
          }

          if (Array.isArray(result.permissions)) {
            setPermissions(result.permissions);
          }

          if (
            typeof result.idle_timeout_enabled === 'boolean' &&
            typeof result.idle_timeout_seconds === 'number'
          ) {
            applySessionPolicy(
              result.idle_timeout_enabled,
              result.idle_timeout_seconds,
            );
          }
        })
        .catch(() => {
          if (!disposed) {
            void lockNow();
          }
        });
    }

    function handleActivity() {
      if (locking || disposed) return;

      const now = performance.now();

      // لو الوقت انتهى أثناء سكون الجهاز، ما نسمحش
      // لأول ضغطة بعد الرجوع إنها تجدد الجلسة.
      if (idleEnabled && now - lastActivityAt >= idleTimeoutMs) {
        void lockNow();
        return;
      }

      lastActivityAt = now;

      scheduleIdleLock();
      touchServer();
    }

    function handleSessionSettingsChanged(event: Event) {
      const settings = (event as CustomEvent<SessionSettings>).detail;

      if (
        !settings ||
        typeof settings.auto_lock_enabled !== 'boolean' ||
        !isSessionIdleMinutes(settings.idle_minutes)
      ) {
        return;
      }

      applySessionPolicy(
        settings.auto_lock_enabled,
        settings.idle_minutes * 60,
      );
    }

    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;

    events.forEach((eventName) => {
      window.addEventListener(eventName, handleActivity);
    });

    window.addEventListener('focus', handleActivity);

    window.addEventListener(
      'erp:session-settings-changed',
      handleSessionSettingsChanged,
    );

    scheduleIdleLock();
    touchServer();

    return () => {
      disposed = true;

      if (idleTimer !== undefined) {
        window.clearTimeout(idleTimer);
      }

      events.forEach((eventName) => {
        window.removeEventListener(eventName, handleActivity);
      });

      window.removeEventListener('focus', handleActivity);

      window.removeEventListener(
        'erp:session-settings-changed',
        handleSessionSettingsChanged,
      );
    };
  }, [user?.id, lockSession, navigate, setPermissions]);

  function togglePageSticky() {
    setPageStickyEnabled((current) => {
      const next = !current;

      localStorage.setItem(
        `erp_page_sticky:${location.pathname}`,
        String(next),
      );

      return next;
    });
  }

  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 1024);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [appLogoUrl, setAppLogoUrl] = useState('');
  const [appName, setAppName] = useState('ERP Store');

  const [appTheme, setAppTheme] = useState<'dark' | 'light'>(
    document.documentElement.getAttribute('data-theme') === 'light'
      ? 'light'
      : 'dark',
  );

  function applyTheme(theme: 'dark' | 'light') {
    setAppTheme(theme);
    document.documentElement.setAttribute('data-theme', theme);
  }

  async function changeTheme(theme: 'dark' | 'light') {
    applyTheme(theme);

    try {
      const result = await window.api.saveAppTheme(theme);

      if (result?.success === false) {
        return;
      }

      if (result?.status?.app_theme) {
        applyTheme(result.status.app_theme === 'light' ? 'light' : 'dark');

        window.dispatchEvent(
          new CustomEvent('license-status-changed', {
            detail: result.status,
          }),
        );
      }
    } catch (error) {
      console.error('Failed to save app theme:', error);
    }
  }
  const isLight = appTheme === 'light';

  const userRole: Role = user?.role === 'admin' ? 'admin' : 'cashier';

  const visibleMenuItems = menuItems.filter((item) => {
    const roleAllowed = !item.roles || item.roles.includes(userRole);

    const permissionAllowed =
      !item.permission || hasUserPermission(user, item.permission);

    return roleAllowed && permissionAllowed;
  });

  const effectiveSidebarOpen = isMobile ? true : sidebarOpen;

  useEffect(() => {
    function handleResize() {
      const nextIsMobile = window.innerWidth <= 1024;
      setIsMobile(nextIsMobile);

      if (!nextIsMobile) {
        setMobileMenuOpen(false);
      }
    }

    handleResize();

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    function handleGlobalEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;

      // لو الصفحة نفسها تعاملت بالفعل مع Esc
      // زي Payment Modal في المبيعات، منعملش حاجة تانية.
      if (event.defaultPrevented) return;

      const modalOverlay = getTopVisiblePopup('.theme-modal-overlay');

      if (modalOverlay) {
        const closeButton = findEscapeCloseButton(modalOverlay);

        if (closeButton) {
          event.preventDefault();
          closeButton.click();
        }

        // طالما فيه Modal مفتوح ممنوع نقفل حاجة تحته.
        return;
      }

      // على الموبايل Esc يقفل القائمة الجانبية.
      if (isMobile && mobileMenuOpen) {
        event.preventDefault();
        setMobileMenuOpen(false);
      }
    }

    document.addEventListener('keydown', handleGlobalEscape);

    return () => {
      document.removeEventListener('keydown', handleGlobalEscape);
    };
  }, [isMobile, mobileMenuOpen]);

  useEffect(() => {
    void window.api
      .getLicenseStatus()
      .then((status) => {
        setAppLogoUrl(status.app_logo_url || '');
        setAppName(status.app_name || 'ERP Store');
        const nextTheme = status.app_theme === 'light' ? 'light' : 'dark';
        applyTheme(nextTheme);
      })
      .catch(() => {
        setAppLogoUrl('');
        setAppName('ERP Store');
      });
  }, []);

  async function handleLogout() {
    try {
      await logout();
      navigate('/');
    } catch (error) {
      console.error('Logout error:', error);
      window.alert('تعذر تسجيل الخروج، حاول مرة أخرى');
    }
  }

  useEffect(() => {
    function handleLicenseChanged(event: Event) {
      const customEvent = event as CustomEvent<any>;

      if (customEvent.detail) {
        setAppLogoUrl(customEvent.detail.app_logo_url || '');
        setAppName(customEvent.detail.app_name || 'ERP Store');
        const nextTheme =
          customEvent.detail.app_theme === 'light' ? 'light' : 'dark';
        setAppTheme(nextTheme);
        document.documentElement.setAttribute('data-theme', nextTheme);
        applyAppTheme(customEvent.detail.app_theme);
      }
    }

    window.addEventListener('license-status-changed', handleLicenseChanged);

    return () => {
      window.removeEventListener(
        'license-status-changed',
        handleLicenseChanged,
      );
    };
  }, []);

  return (
    <div
      className="app-shell"
      style={{
        display: 'grid',
        gridTemplateColumns: isMobile
          ? 'minmax(0, 1fr)'
          : sidebarOpen
            ? 'var(--app-sidebar-width) minmax(0, 1fr)'
            : '92px minmax(0, 1fr)',
        gridTemplateAreas: isMobile ? '"main"' : '"sidebar main"',
        minHeight: '100vh',
        height: '100vh',
        gap: 'var(--app-layout-gap)',
        padding: 'var(--app-shell-padding)',
        background: isLight ? '#eef2ff' : '#08152f',
        color: isLight ? '#111827' : '#fff',
        fontFamily: 'Segoe UI, Tahoma, sans-serif',
        transition: 'grid-template-columns 0.25s ease',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {isMobile && mobileMenuOpen && (
        <button
          type="button"
          aria-label="إغلاق القائمة"
          onClick={() => setMobileMenuOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            border: 'none',
            background: 'rgba(0,0,0,0.55)',
            cursor: 'pointer',
          }}
        />
      )}

      <main
        style={{
          gridArea: 'main',
          display: 'grid',
          gridTemplateRows: 'auto minmax(0, 1fr)',
          gap: 'var(--app-layout-gap)',
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <header
          style={{
            background: isLight
              ? 'rgba(255,255,255,0.96)'
              : 'rgba(17,24,39,0.85)',
            border: isLight
              ? '1px solid rgba(15,23,42,0.10)'
              : '1px solid rgba(255,255,255,0.08)',
            borderRadius: isMobile ? '18px' : '24px',
            padding: 'var(--app-header-padding)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              minWidth: 0,
            }}
          >
            {isMobile && (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                style={mobileMenuButtonStyle}
              >
                ☰
              </button>
            )}

            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  color: isLight ? '#64748b' : '#94a3b8',
                  fontSize: '13px',
                  marginBottom: '6px',
                }}
              >
                أهلاً بك
              </div>

              <h1
                style={{
                  margin: 0,
                  fontSize: 'var(--app-header-title-size)',
                  lineHeight: 1.25,
                  color: isLight ? '#0f172a' : '#fff',
                  wordBreak: 'break-word',
                }}
              >
                {title}
              </h1>
            </div>
          </div>

          <div
            className="app-header-actions"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              minWidth: 0,
              maxWidth: '100%',
              gap: '10px',
            }}
          >
            {(hasUserPermission(user, 'shifts.operate_own') ||
              hasUserPermission(user, 'shifts.manage')) && (
              <ShiftHeaderControl
                user={user}
                isLight={isLight}
                isMobile={isMobile}
              />
            )}
            <button
              type="button"
              onClick={togglePageSticky}
              title={
                pageStickyEnabled
                  ? 'إلغاء تثبيت عناصر الصفحة'
                  : 'تثبيت عناصر الصفحة'
              }
              style={{
                height: '38px',
                padding: '0 12px',
                borderRadius: '10px',
                border: pageStickyEnabled
                  ? '1px solid rgba(37,99,235,0.40)'
                  : '1px solid rgba(148,163,184,0.24)',
                background: pageStickyEnabled
                  ? 'rgba(37,99,235,0.14)'
                  : 'rgba(148,163,184,0.08)',
                color: pageStickyEnabled
                  ? isLight
                    ? '#1d4ed8'
                    : '#93c5fd'
                  : isLight
                    ? '#475569'
                    : '#94a3b8',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {pageStickyEnabled ? '📌 التثبيت مفعّل' : '📍 التثبيت ملغي'}
            </button>
          </div>
        </header>

        <section
          className="app-main-scroll"
          data-page-sticky-enabled={pageStickyEnabled ? 'true' : 'false'}
          style={{
            background: isLight
              ? 'rgba(248,250,252,0.95)'
              : 'rgba(17,24,39,0.7)',
            border: isLight
              ? '1px solid rgba(15,23,42,0.10)'
              : '1px solid rgba(255,255,255,0.08)',
            borderRadius: isMobile ? '18px' : '24px',
            padding: 'var(--app-content-padding)',
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'auto',
            boxSizing: 'border-box',
          }}
        >
          {children}
        </section>
      </main>

      <aside
        className="app-sidebar-scroll"
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        style={{
          gridArea: isMobile ? undefined : 'sidebar',
          position: isMobile ? 'fixed' : 'static',
          top: isMobile ? '10px' : undefined,
          bottom: isMobile ? '10px' : undefined,
          right: isMobile ? '10px' : undefined,
          zIndex: isMobile ? 9999 : undefined,
          width: isMobile ? 'min(320px, calc(100vw - 20px))' : undefined,
          transform: isMobile
            ? mobileMenuOpen
              ? 'translateX(0)'
              : 'translateX(120%)'
            : 'none',
          transition: 'transform 0.25s ease',
          background: isLight
            ? 'rgba(255,255,255,0.94)'
            : 'rgba(10,20,40,0.96)',
          border: isLight
            ? '1px solid rgba(15,23,42,0.10)'
            : '1px solid rgba(255,255,255,0.08)',
          boxShadow: isLight ? '0 18px 45px rgba(15,23,42,0.12)' : undefined,
          borderRadius: isMobile ? '18px' : '24px',
          padding: '16px 12px',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: effectiveSidebarOpen ? 'space-between' : 'center',
            gap: '10px',
            marginBottom: '18px',
          }}
        >
          {effectiveSidebarOpen ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                justifyContent: 'flex-end',
                width: '100%',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '22px', textAlign: 'right' }}>
                  {appName}
                </h2>

                <div
                  style={{
                    color: '#94a3b8',
                    fontSize: '13px',
                    marginTop: '6px',
                    textAlign: 'right',
                  }}
                >
                  نظام إدارة محل الملابس
                </div>
              </div>

              <LogoBox appLogoUrl={appLogoUrl} size={42} />
            </div>
          ) : (
            <LogoBox appLogoUrl={appLogoUrl} size={42} />
          )}

          <button
            type="button"
            onClick={() => {
              if (isMobile) {
                setMobileMenuOpen(false);
              } else {
                toggleSidebar();
              }
            }}
            title={
              isMobile
                ? 'إغلاق القائمة'
                : sidebarOpen
                  ? 'إخفاء القائمة'
                  : 'إظهار القائمة'
            }
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              border: isLight
                ? '1px solid rgba(15,23,42,0.10)'
                : '1px solid rgba(255,255,255,0.08)',
              background: isLight
                ? 'rgba(15,23,42,0.04)'
                : 'rgba(255,255,255,0.05)',
              color: isLight ? '#111827' : '#fff',
              cursor: 'pointer',
              fontSize: '18px',
              flexShrink: 0,
            }}
          >
            {isMobile ? '×' : sidebarOpen ? '‹' : '›'}
          </button>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: effectiveSidebarOpen ? '1fr 1fr' : '1fr',
            gap: '8px',
            marginBottom: '12px',
          }}
        >
          <button
            type="button"
            title="الوضع النهاري"
            onClick={() => void changeTheme('light')}
            style={themeButtonStyle(appTheme === 'light', effectiveSidebarOpen)}
          >
            ☀️
            {effectiveSidebarOpen && <span>نهاري</span>}
          </button>

          <button
            type="button"
            title="الوضع الليلي"
            onClick={() => void changeTheme('dark')}
            style={themeButtonStyle(appTheme === 'dark', effectiveSidebarOpen)}
          >
            🌙
            {effectiveSidebarOpen && <span>ليلي</span>}
          </button>
        </div>

        <nav style={{ display: 'grid', gap: '10px' }}>
          {visibleMenuItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              title={item.title}
              onClick={() => {
                if (item.to === '/sales') {
                  window.dispatchEvent(new CustomEvent('sales-focus-barcode'));
                }

                if (isMobile) {
                  setMobileMenuOpen(false);
                }
              }}
              style={({ isActive }) => ({
                display: 'flex',
                alignItems: 'center',
                justifyContent: effectiveSidebarOpen ? 'flex-start' : 'center',
                gap: '12px',
                minHeight: '50px',
                padding: effectiveSidebarOpen ? '12px 14px' : '12px',
                borderRadius: '16px',
                textDecoration: 'none',
                color: isActive ? '#fff' : isLight ? '#334155' : '#fff',
                background: isActive
                  ? 'linear-gradient(135deg, #2563eb, #3b82f6)'
                  : isLight
                    ? 'rgba(15,23,42,0.04)'
                    : 'rgba(255,255,255,0.04)',
                border: isActive
                  ? '1px solid rgba(37,99,235,0.30)'
                  : isLight
                    ? '1px solid rgba(15,23,42,0.06)'
                    : '1px solid rgba(255,255,255,0.05)',
                textAlign: 'right',
                fontWeight: 600,
                transition: '0.2s ease',
              })}
            >
              <span
                style={{ fontSize: '20px', width: '24px', textAlign: 'center' }}
              >
                {item.icon}
              </span>

              {effectiveSidebarOpen ? (
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden' }}>
                  {item.label}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>

        <div
          style={{
            marginTop: 'auto',
            display: 'grid',
            gap: '12px',
            paddingTop: '16px',
          }}
        >
          <div
            style={{
              borderRadius: '18px',
              padding: effectiveSidebarOpen ? '16px' : '12px 8px',
              background:
                'linear-gradient(135deg, rgba(37,99,235,0.18), rgba(139,92,246,0.12))',
              border: '1px solid rgba(255,255,255,0.08)',
              textAlign: effectiveSidebarOpen ? 'right' : 'center',
            }}
          >
            {effectiveSidebarOpen ? (
              <>
                <div
                  style={{
                    color: '#94a3b8',
                    fontSize: '13px',
                    marginBottom: '6px',
                  }}
                >
                  المستخدم الحالي
                </div>

                <div style={{ fontWeight: 700, fontSize: '16px' }}>
                  {user?.name || '—'}
                </div>

                <div
                  style={{
                    color: '#60a5fa',
                    fontSize: '13px',
                    marginTop: '4px',
                  }}
                >
                  {user?.role === 'admin' ? 'مدير النظام' : 'كاشير'}
                </div>
              </>
            ) : (
              <div style={{ fontSize: '20px' }}>👤</div>
            )}
          </div>

          <button
            type="button"
            onClick={handleLogout}
            title="تسجيل خروج"
            style={{
              width: '100%',
              height: '46px',
              borderRadius: '14px',
              border: '1px solid rgba(239,68,68,0.35)',
              background: 'rgba(239,68,68,0.12)',
              color: '#f87171',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {effectiveSidebarOpen ? 'تسجيل خروج' : '⎋'}
          </button>
        </div>
      </aside>
    </div>
  );
}

function LogoBox({ appLogoUrl, size }: { appLogoUrl: string; size: number }) {
  return (
    <div
      style={{
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '12px',
        background: 'linear-gradient(135deg, #2563eb, #8b5cf6)',
        overflow: 'hidden',
        display: 'grid',
        placeItems: 'center',
        flexShrink: 0,
      }}
    >
      {appLogoUrl ? (
        <img
          key={appLogoUrl}
          src={appLogoUrl}
          alt="App Logo"
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ) : (
        <span style={{ fontSize: '20px' }}>👕</span>
      )}
    </div>
  );
}

const mobileMenuButtonStyle: React.CSSProperties = {
  width: '42px',
  height: '42px',
  borderRadius: '12px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  cursor: 'pointer',
  fontSize: '20px',
};

function themeButtonStyle(
  active: boolean,
  expanded: boolean,
): React.CSSProperties {
  return {
    minHeight: '42px',
    borderRadius: '14px',
    border: active
      ? '1px solid rgba(37,99,235,0.45)'
      : '1px solid rgba(255,255,255,0.10)',
    background: active
      ? 'linear-gradient(135deg, #2563eb, #7c3aed)'
      : 'rgba(255,255,255,0.06)',
    color: active ? '#ffffff' : 'var(--text)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '8px',
    fontWeight: 900,
    cursor: 'pointer',
    padding: expanded ? '0 12px' : '0',
    width: '100%',
  };
}
