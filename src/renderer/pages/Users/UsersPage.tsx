import { useEffect, useState } from 'react';
import PaginationBar, {
  SYSTEM_PAGE_SIZE,
} from '../../components/PaginationBar';
import type { CSSProperties } from 'react';
import { useAuthStore } from '../../store/auth.store';
import { getPasswordPolicyError } from '../../../shared/password-policy';
import {
  PERMISSION_DEFINITIONS,
  normalizePermissions,
  type PermissionKey,
} from '../../../shared/permissions';

type Role = 'admin' | 'cashier';

type UserForm = {
  id?: number;
  name: string;
  username: string;
  password: string;
  role: Role;
  is_active: number;
};

const emptyForm: UserForm = {
  name: '',
  username: '',
  password: '',
  role: 'cashier',
  is_active: 1,
};

export default function UsersPage() {
  const currentUser = useAuthStore((s) => s.user);
  const [users, setUsers] = useState<SystemUser[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersPage, setUsersPage] = useState(1);
  const [form, setForm] = useState<UserForm>(emptyForm);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [passwordUser, setPasswordUser] = useState<SystemUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [activeConfirmUser, setActiveConfirmUser] = useState<SystemUser | null>(
    null,
  );
  const [savingActive, setSavingActive] = useState(false);
  const [pageMessage, setPageMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [permissionUser, setPermissionUser] = useState<SystemUser | null>(null);

  const [permissionSelection, setPermissionSelection] = useState<
    PermissionKey[]
  >([]);

  const [permissionDefaults, setPermissionDefaults] = useState<PermissionKey[]>(
    [],
  );

  const [permissionLoading, setPermissionLoading] = useState(false);

  const [savingPermissions, setSavingPermissions] = useState(false);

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

  const isAdmin = currentUser?.role === 'admin';
  const editing = Boolean(form.id);

  async function loadUsers(page = usersPage) {
    setLoading(true);

    try {
      const safePage = Math.max(1, Number(page || 1));

      const result = await window.api.getUsersPage({
        search,
        limit: SYSTEM_PAGE_SIZE,
        offset: (safePage - 1) * SYSTEM_PAGE_SIZE,
      });

      if (!result.success) {
        showMessage('error', result.message || 'غير مصرح بتحميل المستخدمين');

        setUsers([]);
        setUsersTotal(0);
        return;
      }

      setUsers(Array.isArray(result.users) ? result.users : []);

      setUsersTotal(Number(result.total || 0));

      setUsersPage(safePage);
    } catch (error) {
      console.error('Failed to load users:', error);

      showMessage('error', 'حدث خطأ أثناء تحميل المستخدمين');
    } finally {
      setLoading(false);
    }
  }

  async function handleSave() {
    if (!form.name.trim()) {
      showMessage('error', 'اكتب اسم المستخدم');
      return;
    }

    if (!form.username.trim()) {
      showMessage('error', 'اكتب اسم الدخول');
      return;
    }

    if (!editing) {
      const passwordError = getPasswordPolicyError(form.password);

      if (passwordError) {
        showMessage('error', passwordError);

        return;
      }
    }

    setSaving(true);

    try {
      const result = editing
        ? await window.api.updateSystemUser({
            id: Number(form.id),
            name: form.name,
            username: form.username,
            role: form.role,
            is_active: form.is_active,
          })
        : await window.api.createSystemUser({
            name: form.name,
            username: form.username,
            password: form.password,
            role: form.role,
          });

      if (!result.success) {
        showMessage('error', result.message || 'فشل حفظ المستخدم');
        return;
      }

      showMessage(
        'success',
        editing ? 'تم حفظ تعديل المستخدم بنجاح' : 'تم إضافة المستخدم بنجاح',
      );
      setForm(emptyForm);
      await loadUsers(usersPage);
    } catch (error) {
      console.error('Failed to save user:', error);
      showMessage('error', 'حدث خطأ أثناء حفظ المستخدم');
    } finally {
      setSaving(false);
    }
  }

  function openActiveConfirm(user: SystemUser) {
    const nextActive = user.is_active ? 0 : 1;

    if (user.id === currentUser?.id && nextActive === 0) {
      showMessage('error', 'لا يمكنك تعطيل حسابك الحالي');
      return;
    }

    setActiveConfirmUser(user);
  }

  function closeActiveConfirm() {
    if (savingActive) return;
    setActiveConfirmUser(null);
  }

  async function confirmToggleActive() {
    if (!activeConfirmUser) return;
    if (savingActive) return;

    const nextActive = activeConfirmUser.is_active ? 0 : 1;

    setSavingActive(true);

    try {
      const result = await window.api.setUserActive(
        activeConfirmUser.id,
        nextActive,
      );

      if (!result.success) {
        showMessage('error', result.message || 'فشل تحديث حالة المستخدم');
        return;
      }

      showMessage(
        'success',
        nextActive ? 'تم تفعيل المستخدم بنجاح' : 'تم تعطيل المستخدم بنجاح',
      );

      setActiveConfirmUser(null);
      await loadUsers(usersPage);
    } catch (error) {
      console.error('Failed to update user active state:', error);
      showMessage('error', 'حدث خطأ أثناء تحديث حالة المستخدم');
    } finally {
      setSavingActive(false);
    }
  }

  function openPasswordModal(user: SystemUser) {
    setPasswordUser(user);
    setNewPassword('');
    setConfirmPassword('');
  }

  function closePasswordModal() {
    setPasswordUser(null);
    setNewPassword('');
    setConfirmPassword('');
  }

  async function saveNewPassword() {
    if (!passwordUser) return;
    if (savingPassword) return;

    const password = newPassword;

    const passwordError = getPasswordPolicyError(password);

    if (passwordError) {
      showMessage('error', passwordError);

      return;
    }

    if (password !== confirmPassword) {
      showMessage('error', 'كلمة المرور وتأكيدها غير متطابقين');
      return;
    }

    setSavingPassword(true);

    try {
      const result = await window.api.resetUserPassword(
        passwordUser.id,
        password,
      );

      if (!result.success) {
        showMessage('error', result.message || 'فشل تغيير كلمة المرور');
        return;
      }

      closePasswordModal();
      showMessage('success', 'تم تغيير كلمة المرور بنجاح');
    } catch (error) {
      console.error('Failed to reset password:', error);
      showMessage('error', 'حدث خطأ أثناء تغيير كلمة المرور');
    } finally {
      setSavingPassword(false);
    }
  }

  function startEdit(user: SystemUser) {
    setForm({
      id: user.id,
      name: user.name,
      username: user.username,
      password: '',
      role: user.role === 'admin' ? 'admin' : 'cashier',
      is_active: user.is_active ? 1 : 0,
    });

    document.getElementById('users-entry-form')?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }

  function resetForm() {
    setForm(emptyForm);
  }

  async function openPermissions(user: SystemUser) {
    if (user.role === 'admin') {
      showMessage('error', 'مدير النظام لديه جميع الصلاحيات تلقائيًا');

      return;
    }

    setPermissionLoading(true);

    try {
      const result = await window.api.getUserPermissions(user.id);

      if (!result.success || !result.settings) {
        showMessage('error', result.message || 'تعذر تحميل الصلاحيات');

        return;
      }

      setPermissionUser(user);

      setPermissionDefaults(result.settings.default_permissions);

      setPermissionSelection(result.settings.effective_permissions);
    } catch (error) {
      console.error('Failed to load permissions:', error);

      showMessage('error', 'تعذر تحميل الصلاحيات');
    } finally {
      setPermissionLoading(false);
    }
  }

  function togglePermission(permission: PermissionKey) {
    setPermissionSelection((current) => {
      const exists = current.includes(permission);

      const next = exists
        ? current.filter((item) => item !== permission)
        : [...current, permission];

      return normalizePermissions(next);
    });
  }

  async function savePermissions() {
    if (!permissionUser || savingPermissions) {
      return;
    }

    setSavingPermissions(true);

    try {
      const result = await window.api.setUserPermissions({
        user_id: permissionUser.id,

        permissions: permissionSelection,
      });

      if (!result.success || !result.settings) {
        showMessage('error', result.message || 'فشل حفظ الصلاحيات');

        return;
      }

      setPermissionSelection(result.settings.effective_permissions);

      setPermissionUser(null);

      showMessage('success', 'تم حفظ صلاحيات المستخدم');
    } catch (error) {
      console.error('Failed to save permissions:', error);

      showMessage('error', 'حدث خطأ أثناء حفظ الصلاحيات');
    } finally {
      setSavingPermissions(false);
    }
  }

  useEffect(() => {
    if (!isAdmin) {
      return;
    }

    const handle = window.setTimeout(() => {
      setUsersPage(1);
      void loadUsers(1);
    }, 150);

    return () => {
      window.clearTimeout(handle);
    };
  }, [isAdmin, search]);

  if (!isAdmin) {
    return (
      <div className="glass-card users-access-denied" style={accessDeniedStyle}>
        <div style={{ fontSize: '42px' }}>🔒</div>
        <h2 style={{ margin: 0 }}>غير مصرح</h2>
        <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
          هذه الصفحة متاحة لمدير النظام فقط.
        </p>
      </div>
    );
  }

  return (
    <div
      className="fade-slide-in users-responsive-page"
      style={{ display: 'grid', gap: '18px' }}
    >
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
      <section
        className="glass-card users-header-card"
        style={{
          ...headerStyle,
          display: 'grid',
          gap: '12px',
          direction: 'rtl',
        }}
      >
        <div>
          <h2 style={{ margin: '0 0 8px' }}>إدارة المستخدمين</h2>
          <p style={{ margin: 0, color: '#94a3b8', fontWeight: 700 }}>
            إضافة وتعديل المستخدمين وتحديد صلاحيات المدير والكاشير.
          </p>
        </div>

        <div
          style={{
            width: '100%',
            maxWidth: '420px',
          }}
        >
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم أو Username"
            style={{
              ...inputStyle,
              width: '100%',
            }}
          />
        </div>
      </section>

      <section className="users-management-layout" style={layoutStyle}>
        <div
          id="users-entry-form"
          className="glass-card users-entry-card"
          style={cardStyle}
        >
          <h3 style={{ margin: 0 }}>
            {editing ? 'تعديل مستخدم' : 'إضافة مستخدم جديد'}
          </h3>

          <div className="users-entry-fields" style={formGridStyle}>
            <Field label="الاسم">
              <input
                value={form.name}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder="مثال: أحمد محمد"
                style={inputStyle}
              />
            </Field>

            <Field label="اسم الدخول">
              <input
                value={form.username}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, username: e.target.value }))
                }
                placeholder="مثال: ahmed"
                style={inputStyle}
              />
            </Field>

            {!editing ? (
              <Field label="كلمة المرور">
                <input
                  type="password"
                  value={form.password}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, password: e.target.value }))
                  }
                  placeholder="8 أحرف على الأقل، تتضمن حرفًا ورقمًا"
                  style={inputStyle}
                />
              </Field>
            ) : null}

            <Field label="الصلاحية">
              <select
                value={form.role}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, role: e.target.value as Role }))
                }
                style={inputStyle}
              >
                <option value="cashier">كاشير</option>
                <option value="admin">مدير النظام</option>
              </select>
            </Field>

            {editing ? (
              <Field label="الحالة">
                <select
                  value={form.is_active}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      is_active: Number(e.target.value),
                    }))
                  }
                  style={inputStyle}
                >
                  <option value={1}>مفعل</option>
                  <option value={0}>متوقف</option>
                </select>
              </Field>
            ) : null}
          </div>

          <div
            className="users-entry-actions"
            style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}
          >
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              style={primaryButtonStyle}
            >
              {saving
                ? 'جاري الحفظ...'
                : editing
                  ? 'حفظ التعديل'
                  : 'إضافة المستخدم'}
            </button>

            {editing ? (
              <button
                type="button"
                onClick={resetForm}
                style={secondaryButtonStyle}
              >
                إلغاء التعديل
              </button>
            ) : null}
          </div>
        </div>

        <div className="glass-card users-register-card" style={cardStyle}>
          <h3 style={{ margin: 0 }}>قائمة المستخدمين</h3>

          <div className="users-table-wrap">
            <table
              className="users-responsive-table"
              style={{ width: '100%', borderCollapse: 'collapse' }}
            >
              <thead>
                <tr style={{ color: '#cbd5e1', textAlign: 'right' }}>
                  <th data-column="id" style={thStyle}>
                    #
                  </th>
                  <th data-column="name" style={thStyle}>
                    الاسم
                  </th>
                  <th data-column="username" style={thStyle}>
                    Username
                  </th>
                  <th data-column="role" style={thStyle}>
                    الصلاحية
                  </th>
                  <th data-column="status" style={thStyle}>
                    الحالة
                  </th>
                  <th data-column="actions" style={thStyle}>
                    إجراءات
                  </th>
                </tr>
              </thead>

              <tbody>
                {users.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      style={{
                        ...tdStyle,
                        textAlign: 'center',
                        color: '#94a3b8',
                        padding: '26px',
                      }}
                    >
                      لا يوجد مستخدمين
                    </td>
                  </tr>
                ) : (
                  users.map((user) => (
                    <tr
                      key={user.id}
                      style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
                    >
                      <td data-column="id" data-label="#" style={tdStyle}>
                        {user.id}
                      </td>
                      <td data-column="name" data-label="الاسم" style={tdStyle}>
                        {user.name}
                      </td>
                      <td
                        data-column="username"
                        data-label="Username"
                        style={tdStyle}
                      >
                        {user.username}
                      </td>
                      <td
                        data-column="role"
                        data-label="الصلاحية"
                        style={tdStyle}
                      >
                        <span
                          style={
                            user.role === 'admin'
                              ? adminBadgeStyle
                              : cashierBadgeStyle
                          }
                        >
                          {user.role === 'admin' ? 'مدير' : 'كاشير'}
                        </span>
                      </td>
                      <td
                        data-column="status"
                        data-label="الحالة"
                        style={tdStyle}
                      >
                        <span
                          style={
                            user.is_active
                              ? activeBadgeStyle
                              : inactiveBadgeStyle
                          }
                        >
                          {user.is_active ? 'مفعل' : 'متوقف'}
                        </span>
                      </td>
                      <td
                        data-column="actions"
                        data-label="إجراءات"
                        style={tdStyle}
                      >
                        <div
                          className="users-row-actions"
                          style={{
                            display: 'flex',
                            gap: '8px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => startEdit(user)}
                            style={smallButtonStyle}
                          >
                            تعديل
                          </button>

                          {user.role !== 'admin' && (
                            <button
                              type="button"
                              disabled={permissionLoading}
                              onClick={() => void openPermissions(user)}
                              style={smallButtonStyle}
                            >
                              الصلاحيات
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => openPasswordModal(user)}
                            style={smallButtonStyle}
                          >
                            كلمة المرور
                          </button>

                          <button
                            type="button"
                            onClick={() => openActiveConfirm(user)}
                            style={
                              user.is_active
                                ? dangerButtonStyle
                                : successButtonStyle
                            }
                          >
                            {user.is_active ? 'تعطيل' : 'تفعيل'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={usersPage}
            totalItems={usersTotal}
            loading={loading}
            onPageChange={(page) => {
              void loadUsers(page);
            }}
          />
        </div>
      </section>

      {permissionUser && (
        <div
          className="theme-modal-overlay users-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card users-responsive-dialog users-permissions-dialog"
            style={{
              ...modalStyle,

              width: '760px',

              maxHeight: '85vh',

              overflowY: 'auto',
            }}
          >
            <h3
              style={{
                margin: '0 0 6px',
              }}
            >
              صلاحيات المستخدم
            </h3>

            <p
              style={{
                margin: '0 0 18px',

                color: '#94a3b8',

                fontWeight: 700,
              }}
            >
              {permissionUser.name}
              {' - '}
              {permissionUser.username}
            </p>

            <div
              style={{
                padding: '12px',

                borderRadius: '12px',

                background: 'rgba(59,130,246,0.08)',

                color: '#bfdbfe',

                fontSize: '13px',

                fontWeight: 700,

                lineHeight: 1.7,

                marginBottom: '16px',
              }}
            >
              بعض عمليات التصحيح والإلغاء الحساسة تظل بحاجة لاعتماد مدير حتى لو
              كان المستخدم لديه صلاحية الصفحة.
            </div>

            {Array.from(
              new Set(PERMISSION_DEFINITIONS.map((item) => item.group)),
            ).map((group) => (
              <section
                className="users-permission-group"
                key={group}
                style={{
                  marginBottom: '18px',
                }}
              >
                <h4
                  style={{
                    margin: '0 0 10px',
                  }}
                >
                  {group}
                </h4>

                <div
                  className="users-permission-grid"
                  style={{
                    display: 'grid',

                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',

                    gap: '10px',
                  }}
                >
                  {PERMISSION_DEFINITIONS.filter(
                    (item) => item.group === group,
                  ).map((item) => (
                    <label
                      className="users-permission-option"
                      key={item.key}
                      style={{
                        display: 'flex',

                        alignItems: 'center',

                        gap: '9px',

                        padding: '10px 12px',

                        borderRadius: '12px',

                        background: 'rgba(255,255,255,0.04)',

                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={permissionSelection.includes(item.key)}
                        disabled={item.key === 'dashboard.view'}
                        onChange={() => togglePermission(item.key)}
                      />

                      <span
                        style={{
                          fontWeight: 800,
                        }}
                      >
                        {item.label}
                      </span>
                    </label>
                  ))}
                </div>
              </section>
            ))}

            <div
              style={{
                display: 'flex',

                gap: '10px',

                flexWrap: 'wrap',

                marginTop: '18px',
              }}
            >
              <button
                type="button"
                onClick={() => void savePermissions()}
                disabled={savingPermissions}
                style={primaryButtonStyle}
              >
                {savingPermissions ? 'جاري الحفظ...' : 'حفظ الصلاحيات'}
              </button>

              <button
                type="button"
                onClick={() =>
                  setPermissionSelection(
                    normalizePermissions(permissionDefaults),
                  )
                }
                disabled={savingPermissions}
                style={secondaryButtonStyle}
              >
                استرجاع الافتراضي
              </button>

              <button
                type="button"
                onClick={() => setPermissionUser(null)}
                disabled={savingPermissions}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {passwordUser && (
        <div
          className="theme-modal-overlay users-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card user-password-modal users-responsive-dialog"
            style={modalStyle}
          >
            <h3 style={{ margin: '0 0 8px' }}>تغيير كلمة المرور</h3>

            <p
              style={{ margin: '0 0 18px', color: '#94a3b8', fontWeight: 700 }}
            >
              المستخدم: {passwordUser.name} - {passwordUser.username}
            </p>

            <div style={{ display: 'grid', gap: '14px' }}>
              <Field label="كلمة المرور الجديدة">
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="8 أحرف على الأقل، تتضمن حرفًا ورقمًا"
                  style={inputStyle}
                  autoFocus
                />
              </Field>

              <Field label="تأكيد كلمة المرور">
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="أعد كتابة كلمة المرور"
                  style={inputStyle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void saveNewPassword();
                    }
                  }}
                />
              </Field>
            </div>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                marginTop: '20px',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onClick={() => void saveNewPassword()}
                disabled={savingPassword}
                style={{
                  ...primaryButtonStyle,
                  opacity: savingPassword ? 0.6 : 1,
                  cursor: savingPassword ? 'not-allowed' : 'pointer',
                }}
              >
                {savingPassword ? 'جاري الحفظ...' : 'حفظ كلمة المرور'}
              </button>

              <button
                type="button"
                onClick={closePasswordModal}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {activeConfirmUser && (
        <div
          className="theme-modal-overlay users-dialog-overlay"
          style={modalOverlayStyle}
        >
          <div
            className="theme-modal-card user-active-modal users-responsive-dialog"
            style={modalStyle}
          >
            <h3
              className={`user-active-title ${
                activeConfirmUser.is_active ? 'disable' : 'enable'
              }`}
              style={{ margin: '0 0 8px' }}
            >
              {activeConfirmUser.is_active ? 'تعطيل مستخدم' : 'تفعيل مستخدم'}
            </h3>

            <p
              style={{
                margin: '0 0 18px',
                color: '#94a3b8',
                fontWeight: 700,
                lineHeight: 1.8,
              }}
            >
              هل أنت متأكد من {activeConfirmUser.is_active ? 'تعطيل' : 'تفعيل'}{' '}
              المستخدم:
              <br />
              <span style={{ color: '#fff' }}>
                {activeConfirmUser.name} - {activeConfirmUser.username}
              </span>
            </p>

            <div
              style={{
                display: 'flex',
                gap: '10px',
                marginTop: '20px',
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                className={`user-active-action ${
                  activeConfirmUser.is_active ? 'disable' : 'enable'
                }`}
                onClick={() => void confirmToggleActive()}
                disabled={savingActive}
                style={{
                  ...(activeConfirmUser.is_active
                    ? dangerButtonStyle
                    : successButtonStyle),
                  opacity: savingActive ? 0.6 : 1,
                  cursor: savingActive ? 'not-allowed' : 'pointer',
                }}
              >
                {savingActive
                  ? 'جاري الحفظ...'
                  : activeConfirmUser.is_active
                    ? 'تعطيل المستخدم'
                    : 'تفعيل المستخدم'}
              </button>

              <button
                type="button"
                onClick={closeActiveConfirm}
                style={secondaryButtonStyle}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: 'grid', gap: '8px' }}>
      <span style={{ color: '#cbd5e1', fontWeight: 800 }}>{label}</span>
      {children}
    </label>
  );
}

const accessDeniedStyle: CSSProperties = {
  padding: '40px',
  borderRadius: '24px',
  minHeight: '300px',
  display: 'grid',
  placeItems: 'center',
  textAlign: 'center',
  gap: '12px',
};

const headerStyle: CSSProperties = {
  padding: '20px',
  borderRadius: '22px',
  display: 'flex',
  justifyContent: 'space-between',
  gap: '16px',
  alignItems: 'center',
  flexWrap: 'wrap',
};

const layoutStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(300px, 420px) minmax(420px, 1fr)',
  gap: '18px',
  alignItems: 'start',
};

const cardStyle: CSSProperties = {
  padding: '18px',
  borderRadius: '20px',
  display: 'grid',
  gap: '16px',
};

const formGridStyle: CSSProperties = {
  display: 'grid',
  gap: '14px',
};

const inputStyle: CSSProperties = {
  height: '44px',
  borderRadius: '12px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: 'rgba(255,255,255,0.05)',
  color: '#fff',
  outline: 'none',
  padding: '0 12px',
  textAlign: 'right',
  direction: 'rtl',
  boxSizing: 'border-box',
  minWidth: 0,
};

const primaryButtonStyle: CSSProperties = {
  border: 'none',
  height: '44px',
  borderRadius: '12px',
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const secondaryButtonStyle: CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  height: '44px',
  borderRadius: '12px',
  background: 'rgba(255,255,255,0.06)',
  color: '#fff',
  fontWeight: 900,
  padding: '0 18px',
  cursor: 'pointer',
};

const smallButtonStyle: CSSProperties = {
  border: '1px solid rgba(96,165,250,0.28)',
  minHeight: '34px',
  borderRadius: '10px',
  background: 'rgba(37,99,235,0.12)',
  color: '#93c5fd',
  fontWeight: 900,
  padding: '0 10px',
  cursor: 'pointer',
};

const dangerButtonStyle: CSSProperties = {
  ...smallButtonStyle,
  border: '1px solid rgba(239,68,68,0.32)',
  background: 'rgba(239,68,68,0.12)',
  color: '#fca5a5',
};

const successButtonStyle: CSSProperties = {
  ...smallButtonStyle,
  border: '1px solid rgba(16,185,129,0.32)',
  background: 'rgba(16,185,129,0.12)',
  color: '#6ee7b7',
};

const thStyle: CSSProperties = {
  padding: '12px',
  fontWeight: 900,
  whiteSpace: 'nowrap',
};

const tdStyle: CSSProperties = {
  padding: '12px',
  color: '#e5e7eb',
  whiteSpace: 'nowrap',
};

const adminBadgeStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: '999px',
  background: 'rgba(139,92,246,0.16)',
  color: '#c4b5fd',
  fontWeight: 900,
};

const cashierBadgeStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: '999px',
  background: 'rgba(59,130,246,0.16)',
  color: '#93c5fd',
  fontWeight: 900,
};

const activeBadgeStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: '999px',
  background: 'rgba(16,185,129,0.16)',
  color: '#6ee7b7',
  fontWeight: 900,
};

const inactiveBadgeStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: '999px',
  background: 'rgba(239,68,68,0.16)',
  color: '#fca5a5',
  fontWeight: 900,
};

const modalOverlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0,0,0,0.60)',
  zIndex: 99999,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '20px',
};

const modalStyle: CSSProperties = {
  width: '460px',
  maxWidth: '100%',
  borderRadius: '20px',
  border: '1px solid rgba(255,255,255,0.10)',
  background: '#111827',
  padding: '22px',
  direction: 'rtl',
  boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
};
