import { getDb } from '../db';
import { hashPassword } from '../../security/password';
import {
  getRoleDefaultPermissions,
  isPermissionKey,
  PERMISSION_KEYS,
  normalizePermissions,
  type PermissionKey,
} from '../../../shared/permissions';
import { assertPasswordPolicy } from '../../../shared/password-policy';

export type UserRow = {
  id: number;
  name: string;
  username: string;
  password: string;
  role: string;
  is_active: number;
  must_change_password: number;
  created_at: string;
};

export type PublicUserRow = Omit<UserRow, 'password'>;

type UpdateUserInput = {
  id: number;
  name: string;
  username: string;
  role: string;
  is_active?: number;
};

function toPublicUser(user: UserRow): PublicUserRow {
  const { password, ...safeUser } = user;
  return safeUser;
}

function normalizeRole(role?: string) {
  return role === 'admin' ? 'admin' : 'cashier';
}

type UserPermissionOverrideRow = {
  permission: string;
  allowed: number;
};

export function getEffectiveUserPermissions(
  userIdInput: number,
): PermissionKey[] {
  const userId = Number(userIdInput);

  const user = getUserByIdInternal(userId);

  if (!user || Number(user.is_active) !== 1) {
    return [];
  }

  if (user.role === 'admin') {
    return [...PERMISSION_KEYS];
  }

  const effective = new Set<PermissionKey>(
    getRoleDefaultPermissions(user.role),
  );

  const overrides = getDb()
    .prepare(
      `
      SELECT
        permission,
        allowed

      FROM user_permissions

      WHERE user_id = ?
      `,
    )
    .all(userId) as UserPermissionOverrideRow[];

  for (const row of overrides) {
    if (!isPermissionKey(row.permission)) {
      continue;
    }

    if (Number(row.allowed) === 1) {
      effective.add(row.permission);
    } else {
      effective.delete(row.permission);
    }
  }

  return [...effective];
}

export function userHasPermission(userId: number, permission: PermissionKey) {
  return getEffectiveUserPermissions(userId).includes(permission);
}

export function getUserPermissionSettings(userIdInput: number) {
  const userId = Number(userIdInput);

  const user = getUserByIdInternal(userId);

  if (!user) {
    throw new Error('المستخدم غير موجود');
  }

  const overrides = getDb()
    .prepare(
      `
      SELECT
        permission,
        allowed

      FROM user_permissions

      WHERE user_id = ?

      ORDER BY permission ASC
      `,
    )
    .all(userId) as UserPermissionOverrideRow[];

  return {
    user_id: user.id,

    role: user.role,

    is_active: Number(user.is_active),

    customizable: user.role !== 'admin',

    default_permissions: getRoleDefaultPermissions(user.role),

    overrides: overrides.filter((row) => isPermissionKey(row.permission)),

    effective_permissions: getEffectiveUserPermissions(user.id),
  };
}

export function setUserPermissions(
  userIdInput: number,
  permissionsInput: readonly string[],
) {
  const db = getDb();

  const userId = Number(userIdInput);

  const user = getUserByIdInternal(userId);

  if (!user) {
    throw new Error('المستخدم غير موجود');
  }

  if (user.role === 'admin') {
    throw new Error('صلاحيات مدير النظام كاملة وثابتة');
  }

  const rawPermissions = Array.isArray(permissionsInput)
    ? permissionsInput
    : [];

  const invalidPermission = rawPermissions.find(
    (permission) => !isPermissionKey(String(permission)),
  );

  if (invalidPermission) {
    throw new Error(`صلاحية غير معروفة: ${invalidPermission}`);
  }

  const desired = new Set<PermissionKey>(normalizePermissions(rawPermissions));

  const defaults = new Set<PermissionKey>(getRoleDefaultPermissions(user.role));

  const tx = db.transaction(() => {
    db.prepare(
      `
      DELETE FROM user_permissions

      WHERE user_id = ?
      `,
    ).run(userId);

    const insert = db.prepare(
      `
        INSERT INTO user_permissions (
          user_id,
          permission,
          allowed
        )

        VALUES (?, ?, ?)
        `,
    );

    for (const permission of PERMISSION_KEYS) {
      const desiredAllowed = desired.has(permission);

      const defaultAllowed = defaults.has(permission);

      /*
       * نخزن Overrides فقط.
       * لو القيمة زي Default Role
       * مش محتاجين Row.
       */
      if (desiredAllowed === defaultAllowed) {
        continue;
      }

      insert.run(
        userId,

        permission,

        desiredAllowed ? 1 : 0,
      );
    }
  });

  tx();

  return getUserPermissionSettings(userId);
}

function getUserByIdInternal(id: number): UserRow | undefined {
  const db = getDb();

  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as
    UserRow | undefined;
}

function countOtherActiveAdmins(userId: number) {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM users
      WHERE id <> ?
        AND role = 'admin'
        AND is_active = 1
      `,
    )
    .get(userId) as { count: number };

  return Number(row.count || 0);
}

function ensureUsernameAvailable(username: string, exceptUserId?: number) {
  const db = getDb();

  const existing = exceptUserId
    ? db
        .prepare(`SELECT id FROM users WHERE username = ? AND id <> ? LIMIT 1`)
        .get(username, exceptUserId)
    : db
        .prepare(`SELECT id FROM users WHERE username = ? LIMIT 1`)
        .get(username);

  if (existing) {
    throw new Error('اسم المستخدم مستخدم بالفعل');
  }
}

function ensureCanChangeAdminStatus(
  userId: number,
  nextRole: string,
  nextActive: number,
) {
  const current = getUserByIdInternal(userId);

  if (!current) {
    throw new Error('المستخدم غير موجود');
  }

  const isRemovingAdminPower =
    current.role === 'admin' &&
    (nextRole !== 'admin' || Number(nextActive) !== 1);

  if (isRemovingAdminPower && countOtherActiveAdmins(userId) === 0) {
    throw new Error('لا يمكن تعطيل أو تغيير آخر مدير في النظام');
  }
}

export function listUsers(search = ''): PublicUserRow[] {
  const db = getDb();
  const cleanSearch = search.trim();

  if (!cleanSearch) {
    return db
      .prepare(
        `
        SELECT id, name, username, role, is_active, created_at
        FROM users
        ORDER BY id ASC
        `,
      )
      .all() as PublicUserRow[];
  }

  return db
    .prepare(
      `
      SELECT id, name, username, role, is_active, created_at
      FROM users
      WHERE name LIKE ?
         OR username LIKE ?
         OR role LIKE ?
      ORDER BY id ASC
      `,
    )
    .all(
      `%${cleanSearch}%`,
      `%${cleanSearch}%`,
      `%${cleanSearch}%`,
    ) as PublicUserRow[];
}

export function listUsersPage(input?: {
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();

  const search = String(input?.search || '').trim();

  const limit = Math.min(Math.max(Number(input?.limit || 50), 1), 200);

  const offset = Math.max(Number(input?.offset || 0), 0);

  const where: string[] = [];
  const params: any[] = [];

  if (search) {
    where.push(`
      (
        name LIKE ?
        OR username LIKE ?
        OR role LIKE ?
      )
    `);

    const q = `%${search}%`;

    params.push(q, q, q);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `
      SELECT
        id,
        name,
        username,
        role,
        is_active,
        created_at
      FROM users
      ${whereSql}
      ORDER BY id ASC
      LIMIT ?
      OFFSET ?
    `,
    )
    .all(...params, limit, offset) as PublicUserRow[];

  const totalRow = db
    .prepare(
      `
      SELECT COUNT(*) AS total
      FROM users
      ${whereSql}
    `,
    )
    .get(...params) as {
    total: number;
  };

  return {
    rows,
    total: Number(totalRow?.total || 0),
    limit,
    offset,
  };
}

export function createUser(
  name: string,
  username: string,
  password: string,
  role: string = 'cashier',
  options?: {
    mustChangePassword?: boolean;
  },
): PublicUserRow {
  const db = getDb();

  const cleanName = name.trim();

  const cleanUsername = username.trim();

  /*
   * لا نعمل trim للباسورد.
   */
  const rawPassword = assertPasswordPolicy(password);

  const cleanRole = normalizeRole(role);

  if (!cleanName) {
    throw new Error('اسم المستخدم مطلوب');
  }

  if (!cleanUsername) {
    throw new Error('اسم الدخول مطلوب');
  }

  ensureUsernameAvailable(cleanUsername);

  const result = db
    .prepare(
      `
      INSERT INTO users (
        name,
        username,
        password,
        role,
        is_active,
        must_change_password
      )

      VALUES (
        ?, ?, ?, ?, 1, ?
      )
      `,
    )
    .run(
      cleanName,
      cleanUsername,
      hashPassword(rawPassword),
      cleanRole,
      options?.mustChangePassword ? 1 : 0,
    );

  const created = getUserByIdInternal(Number(result.lastInsertRowid));

  if (!created) {
    throw new Error('فشل إنشاء المستخدم');
  }

  return toPublicUser(created);
}

export function updateUser(input: UpdateUserInput): PublicUserRow {
  const db = getDb();

  const current = getUserByIdInternal(input.id);

  if (!current) {
    throw new Error('المستخدم غير موجود');
  }

  const cleanName = input.name.trim();
  const cleanUsername = input.username.trim();
  const cleanRole = normalizeRole(input.role);
  const nextActive = input.is_active === 0 ? 0 : 1;

  if (!cleanName) {
    throw new Error('اسم المستخدم مطلوب');
  }

  if (!cleanUsername) {
    throw new Error('اسم الدخول مطلوب');
  }

  ensureUsernameAvailable(cleanUsername, input.id);
  ensureCanChangeAdminStatus(input.id, cleanRole, nextActive);

  db.prepare(
    `
    UPDATE users
    SET name = ?,
        username = ?,
        role = ?,
        is_active = ?
    WHERE id = ?
    `,
  ).run(cleanName, cleanUsername, cleanRole, nextActive, input.id);

  if (cleanRole !== current.role) {
    db.prepare(
      `
      DELETE FROM user_permissions

      WHERE user_id = ?
      `,
    ).run(input.id);
  }

  const updated = getUserByIdInternal(input.id);

  if (!updated) {
    throw new Error('فشل تحديث المستخدم');
  }

  return toPublicUser(updated);
}

export function setUserActive(userId: number, isActive: number): PublicUserRow {
  const db = getDb();
  const current = getUserByIdInternal(userId);

  if (!current) {
    throw new Error('المستخدم غير موجود');
  }

  const nextActive = isActive ? 1 : 0;

  ensureCanChangeAdminStatus(userId, current.role, nextActive);

  db.prepare(`UPDATE users SET is_active = ? WHERE id = ?`).run(
    nextActive,
    userId,
  );

  const updated = getUserByIdInternal(userId);

  if (!updated) {
    throw new Error('فشل تحديث حالة المستخدم');
  }

  return toPublicUser(updated);
}

export function resetUserPassword(
  userId: number,
  password: string,
  mustChangePassword = true,
): PublicUserRow {
  const db = getDb();

  const rawPassword = assertPasswordPolicy(password);

  const current = getUserByIdInternal(userId);

  if (!current) {
    throw new Error('المستخدم غير موجود');
  }

  db.prepare(
    `
    UPDATE users

    SET
      password = ?,
      must_change_password = ?

    WHERE id = ?
    `,
  ).run(hashPassword(rawPassword), mustChangePassword ? 1 : 0, userId);

  const updated = getUserByIdInternal(userId);

  if (!updated) {
    throw new Error('فشل تغيير كلمة المرور');
  }

  return toPublicUser(updated);
}

export function changeOwnPassword(
  userId: number,
  password: string,
): PublicUserRow {
  return resetUserPassword(userId, password, false);
}

export function setUserPasswordChangeRequired(
  userId: number,
  required: boolean,
): void {
  const db = getDb();

  db.prepare(
    `
    UPDATE users

    SET
      must_change_password = ?

    WHERE id = ?
    `,
  ).run(required ? 1 : 0, userId);
}

export function getAuthBootstrapStatus() {
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        COUNT(*) AS total_users,

        SUM(
          CASE
            WHEN
              role = 'admin'
              AND is_active = 1
            THEN 1
            ELSE 0
          END
        ) AS active_admins

      FROM users
      `,
    )
    .get() as {
    total_users: number;
    active_admins: number | null;
  };

  const totalUsers = Number(row?.total_users || 0);

  const activeAdmins = Number(row?.active_admins || 0);

  return {
    total_users: totalUsers,

    active_admins: activeAdmins,

    needs_setup: totalUsers === 0,

    blocked: totalUsers > 0 && activeAdmins === 0,
  };
}

export function createInitialAdmin(
  name: string,
  username: string,
  password: string,
): PublicUserRow {
  const status = getAuthBootstrapStatus();

  if (!status.needs_setup) {
    throw new Error('تم إعداد حساب مدير للنظام بالفعل');
  }

  return createUser(name, username, password, 'admin', {
    mustChangePassword: false,
  });
}

export function findUserByUsername(username: string): UserRow | undefined {
  const db = getDb();

  return db
    .prepare(
      `
      SELECT *
      FROM users

      WHERE
        username = ?
        AND is_active = 1
      `,
    )
    .get(username.trim()) as UserRow | undefined;
}

export function upgradeUserPasswordHash(
  userId: number,
  password: string,
): void {
  const db = getDb();

  db.prepare(`UPDATE users SET password = ? WHERE id = ?`).run(
    hashPassword(String(password ?? '')),
    userId,
  );
}

export function getUserAuditSnapshot(userId: number) {
  const user = getUserByIdInternal(userId);

  if (!user) {
    throw new Error('User audit snapshot not found.');
  }

  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    is_active: user.is_active,
    effective_permissions: getEffectiveUserPermissions(user.id).sort(),
  };
}
