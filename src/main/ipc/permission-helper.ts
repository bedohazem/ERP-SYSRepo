import { getDb } from '../database/db';
import { verifyPassword } from '../security/password';
import { logAction } from './activity-helper';

const MAX_APPROVAL_FAILURES = 5;
const APPROVAL_LOCK_MS = 60 * 1000;

/*
 * المحاولات محسوبة على المستخدم الحالي، فالخروج والدخول تاني
 * مش بيصفّرها. الوقت Monotonic عشان تغيير ساعة الجهاز ما يفكش القفل.
 */
const approvalAttempts = new Map<
  number,
  { failures: number; lockedUntil: number }
>();

function assertApprovalNotLocked(actorId: number): void {
  const lockedUntil = approvalAttempts.get(actorId)?.lockedUntil ?? 0;
  const remaining = lockedUntil - performance.now();

  if (remaining > 0) {
    throw new Error(getApprovalLockMessage(remaining));
  }
}

function getApprovalLockMessage(remainingMs: number): string {
  return `محاولات كثيرة بكلمة مرور مدير غير صحيحة. حاول مرة أخرى بعد ${Math.ceil(remainingMs / 1000)} ثانية`;
}

/** يسجل المحاولة الغلط ويقفل الموافقات مؤقتًا بعد آخر محاولة مسموحة. */
function rejectApproval(
  actorId: number,
  username: string,
  message: string,
): never {
  const failures = (approvalAttempts.get(actorId)?.failures ?? 0) + 1;
  const locked = failures >= MAX_APPROVAL_FAILURES;

  approvalAttempts.set(actorId, {
    failures: locked ? 0 : failures,
    lockedUntil: locked ? performance.now() + APPROVAL_LOCK_MS : 0,
  });

  logAction({
    actor_id: actorId,
    action: 'admin_approval_failed',
    entity: 'auth',
    details: {
      username,
      reason: locked
        ? `${message}، وتم إيقاف المحاولات ${APPROVAL_LOCK_MS / 1000} ثانية`
        : message,
    },
  });

  throw new Error(locked ? getApprovalLockMessage(APPROVAL_LOCK_MS) : message);
}

export function requireAdmin(actorId?: number | null): void {
  const cleanActorId = Number(actorId || 0);

  if (!cleanActorId) {
    throw new Error('غير مصرح بتنفيذ هذه العملية');
  }

  const db = getDb();

  const user = db
    .prepare(
      `
      SELECT id, role, is_active
      FROM users
      WHERE id = ?
      LIMIT 1
      `,
    )
    .get(cleanActorId) as
    | {
        id: number;
        role: string;
        is_active: number;
      }
    | undefined;

  if (!user || user.is_active !== 1 || user.role !== 'admin') {
    throw new Error('هذه العملية متاحة لمدير النظام فقط');
  }
}

export type AdminApprovalIdentity = {
  id: number;
  name: string;
  username: string;
};

export function requireAdminPassword(
  actorId?: number | null,

  password?: string | null,
): AdminApprovalIdentity {
  requireAdmin(actorId);

  const cleanActorId = Number(actorId || 0);

  const cleanPassword = String(password || '');

  if (!cleanPassword) {
    throw new Error('اكتب كلمة مرور المدير');
  }

  assertApprovalNotLocked(cleanActorId);

  const db = getDb();

  const user = db
    .prepare(
      `
      SELECT
        id,
        name,
        username,
        password

      FROM users

      WHERE
        id = ?
        AND role = 'admin'
        AND is_active = 1

      LIMIT 1
      `,
    )
    .get(cleanActorId) as
    | {
        id: number;
        name: string;
        username: string;
        password: string;
      }
    | undefined;

  if (!user || !verifyPassword(cleanPassword, user.password)) {
    rejectApproval(
      cleanActorId,
      user?.username ?? '',
      'كلمة مرور المدير غير صحيحة',
    );
  }

  approvalAttempts.delete(cleanActorId);

  return {
    id: Number(user.id),

    name: user.name,

    username: user.username,
  };
}

export function requireAdminApproval(
  actorId: number,

  username?: string | null,

  password?: string | null,
): AdminApprovalIdentity {
  const cleanUsername = String(username || '').trim();

  const cleanPassword = String(password || '');

  if (!cleanUsername) {
    throw new Error('اكتب اسم مستخدم المدير');
  }

  if (!cleanPassword) {
    throw new Error('اكتب كلمة مرور المدير');
  }

  assertApprovalNotLocked(actorId);

  const db = getDb();

  const admin = db
    .prepare(
      `
      SELECT
        id,
        name,
        username,
        password

      FROM users

      WHERE
        username = ?
        AND role = 'admin'
        AND is_active = 1

      LIMIT 1
      `,
    )
    .get(cleanUsername) as
    | {
        id: number;
        name: string;
        username: string;
        password: string;
      }
    | undefined;

  /*
   * رسالة موحدة عشان ما نكشفش
   * هل Username المدير موجود.
   */
  if (!admin || !verifyPassword(cleanPassword, admin.password)) {
    rejectApproval(actorId, cleanUsername, 'بيانات اعتماد المدير غير صحيحة');
  }

  approvalAttempts.delete(actorId);

  return {
    id: Number(admin.id),

    name: admin.name,

    username: admin.username,
  };
}

export function requireAdminApprovalForActor(
  actor: {
    id: number;
    role: string;
  },

  adminUsername?: string | null,

  adminPassword?: string | null,
): AdminApprovalIdentity {
  /*
   * لو المستخدم الحالي Admin:
   * لازم يؤكد بباسورده هو.
   */
  if (actor.role === 'admin') {
    return requireAdminPassword(actor.id, adminPassword);
  }

  /*
   * Cashier يحتاج هوية مدير
   * مستقلة: Username + Password.
   */
  return requireAdminApproval(actor.id, adminUsername, adminPassword);
}
