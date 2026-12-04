import { EventEmitter } from 'node:events';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { closeDb, getDb, resetDatabaseData } from '../../src/main/database/db';
import {
  createUser,
  findUserByUsername,
  resetUserPassword,
  setUserActive,
  updateUser,
} from '../../src/main/database/repositories/user.repo';
import { registerAuthIpc } from '../../src/main/ipc/auth.ipc';
import {
  isPasswordHashed,
  verifyPassword,
} from '../../src/main/security/password';
import {
  getSessionSettings,
  saveSessionSettings,
} from '../../src/main/database/repositories/session-settings.repo';

import { DEFAULT_SESSION_SETTINGS } from '../../src/shared/session-settings';

type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => any;
const handlers = new Map<string, Handler>();

function makeClient() {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
  });

  const event = {
    sender,
    senderFrame: sender.mainFrame,
  } as unknown as IpcMainInvokeEvent;

  return { sender, event };
}

async function invoke(
  event: IpcMainInvokeEvent,
  channel: string,
  ...args: any[]
) {
  const handler = handlers.get(channel);

  if (!handler) {
    throw new Error('Missing handler: ' + channel);
  }

  return handler(event, ...args);
}

async function login(
  event: IpcMainInvokeEvent,
  username = 'admin',
  password = 'Admin1234',
) {
  const result = await invoke(event, 'auth:login', {
    username,
    password,
  });

  expect(result.success).toBe(true);
  expect(result.user.password).toBeUndefined();

  return result.user;
}

describe('auth IPC authorization', () => {
  beforeAll(() => {
    vi.mocked(ipcMain.handle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });

    registerAuthIpc();
  });

  beforeEach(() => {
    closeDb();
    getDb();
    resetDatabaseData();
  }, 30_000);

  afterAll(() => {
    vi.mocked(ipcMain.handle).mockReset();
    closeDb();
  });

  it('does not expose public registration', () => {
    expect(handlers.has('auth:register')).toBe(false);
  });

  it('records login logout and failed login activity', async () => {
    const first = makeClient();

    const admin = await login(first.event);

    expect((await invoke(first.event, 'auth:logout')).success).toBe(true);

    const second = makeClient();

    const failed = await invoke(second.event, 'auth:login', {
      username: 'admin',
      password: 'wrong-password',
    });

    expect(failed.success).toBe(false);

    const logs = getDb()
      .prepare(
        `
        SELECT
          user_id,
          action,
          entity
        FROM activity_logs
        ORDER BY id ASC
        `,
      )
      .all() as Array<{
      user_id: number | null;
      action: string;
      entity: string;
    }>;

    expect(logs.map((row) => row.action)).toEqual([
      'auth_login_succeeded',
      'auth_logout',
      'auth_login_failed',
    ]);

    expect(logs[0].user_id).toBe(admin.id);

    expect(logs[1].user_id).toBe(admin.id);

    expect(logs[2].user_id).toBeNull();

    for (const row of logs) {
      expect(row.entity).toBe('auth');
    }
  });

  it.each(['anonymous', 'cashier'])(
    'rejects forged admin IDs from %s without changing users',
    async (kind) => {
      const { event } = makeClient();
      const admin = findUserByUsername('admin')!;
      const cashier = createUser(
        'Cashier',
        'cashier_test',
        'Cashier5678',
        'cashier',
      );

      if (kind === 'cashier') {
        await login(event, cashier.username, 'Cashier5678');
      }

      // تجاهل Log تسجيل الدخول هنا؛
      // الاختبار مخصص للتأكد أن المحاولات
      // غير المصرح بها لا تنشئ Logs.
      getDb().prepare('DELETE FROM activity_logs').run();

      const before = getDb().prepare('SELECT * FROM users ORDER BY id').all();

      const attempts: Array<[string, ...any[]]> = [
        ['users:list', { actor_id: admin.id }],
        ['users:list-page', { actor_id: admin.id }],
        [
          'users:create',
          {
            name: 'Unauthorized',
            username: 'unauthorized',
            password: '5678',
            role: 'admin',
            actor_id: admin.id,
          },
        ],
        [
          'users:update',
          {
            id: cashier.id,
            name: cashier.name,
            username: cashier.username,
            role: 'admin',
            is_active: 1,
            actor_id: admin.id,
          },
        ],
        ['users:set-active', cashier.id, 0, admin.id],
        ['users:reset-password', admin.id, '5678', admin.id],
      ];

      for (const [channel, ...args] of attempts) {
        const result = await invoke(event, channel, ...args);
        expect(result.success).toBe(false);
      }

      expect(getDb().prepare('SELECT * FROM users ORDER BY id').all()).toEqual(
        before,
      );

      expect(getDb().prepare('SELECT * FROM activity_logs').all()).toHaveLength(
        0,
      );
    },
  );

  it('lets the authenticated admin manage users and records the real actor', async () => {
    const { event } = makeClient();
    const admin = await login(event);
    // تسجيل الدخول له Audit منفصل.
    // هنا نختبر Logs إدارة المستخدمين فقط.
    getDb().prepare('DELETE FROM activity_logs').run();
    const created = await invoke(event, 'users:create', {
      name: 'Managed',
      username: 'managed',
      password: 'Managed123',
      role: 'admin',
      actor_id: 999999,
    });

    expect(created.success).toBe(true);
    expect(created.user.password).toBeUndefined();

    const id = created.user.id;

    const updated = await invoke(event, 'users:update', {
      id,
      name: 'Managed Updated',
      username: 'managed',
      role: 'cashier',
      is_active: 1,
      actor_id: 999999,
    });

    expect(updated.success).toBe(true);

    expect(
      (await invoke(event, 'users:set-active', id, 0, 999999)).success,
    ).toBe(true);

    expect(
      (await invoke(event, 'users:set-active', id, 1, 999999)).success,
    ).toBe(true);

    expect(
      (await invoke(event, 'users:reset-password', id, 'Reset9012', 999999))
        .success,
    ).toBe(true);

    const listed = await invoke(event, 'users:list');
    const paged = await invoke(event, 'users:list-page', {
      limit: 1,
      offset: 0,
    });

    expect(listed.success).toBe(true);
    expect(listed.users).toHaveLength(2);
    expect(paged.success).toBe(true);
    expect(paged.total).toBe(2);
    expect(paged.users).toHaveLength(1);

    for (const user of [...listed.users, ...paged.users]) {
      expect(user.password).toBeUndefined();
    }

    expect(
      verifyPassword('Reset9012', findUserByUsername('managed')!.password),
    ).toBe(true);

    const logs = getDb()
      .prepare('SELECT user_id FROM activity_logs ORDER BY id')
      .all() as Array<{ user_id: number }>;

    expect(logs).toHaveLength(5);

    for (const row of logs) {
      expect(row.user_id).toBe(admin.id);
    }

    const cashierClient = makeClient();

    const cashierLogin = await invoke(cashierClient.event, 'auth:login', {
      username: 'managed',
      password: 'Reset9012',
    });

    expect(cashierLogin.success).toBe(true);
    expect(cashierLogin.requires_password_change).toBe(false);
  });

  it('records safe user snapshots before and after changes', async () => {
    const { event } = makeClient();

    await login(event);

    const created = await invoke(event, 'users:create', {
      name: 'Audit User Before',
      username: 'audit_user_before',
      password: 'AuditUser1234',
      role: 'cashier',
    });

    expect(created.success).toBe(true);

    const id = created.user.id;

    const updated = await invoke(event, 'users:update', {
      id,
      name: 'Audit User After',
      username: 'audit_user_after',
      role: 'admin',
      is_active: 1,
    });

    expect(updated.success).toBe(true);

    const getAudit = (action: string) => {
      const row = getDb()
        .prepare(
          'SELECT details FROM activity_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get(action, id) as { details: string };

      return JSON.parse(row.details);
    };

    const audit = getAudit('user_updated');

    expect(audit.before.name).toBe('Audit User Before');
    expect(audit.after.name).toBe('Audit User After');
    expect(audit.before.username).toBe('audit_user_before');
    expect(audit.after.username).toBe('audit_user_after');
    expect(audit.before.role).toBe('cashier');
    expect(audit.after.role).toBe('admin');

    expect(audit.before.effective_permissions).not.toContain('activity.view');

    expect(audit.after.effective_permissions).toContain('activity.view');

    expect(audit.before.password).toBeUndefined();
    expect(audit.after.password).toBeUndefined();
    expect(audit.after.password_hash).toBeUndefined();

    expect(JSON.stringify(audit)).not.toContain('AuditUser1234');

    const disabled = await invoke(event, 'users:set-active', id, 0);

    expect(disabled.success).toBe(true);

    const disabledAudit = getAudit('user_deactivated');

    expect(disabledAudit.before.is_active).toBe(1);
    expect(disabledAudit.after.is_active).toBe(0);
    expect(disabledAudit.after.effective_permissions).toEqual([]);
  });

  it('strictly validates users IPC inputs without changing user data', async () => {
    const { event } = makeClient();

    await login(event);

    const managed = createUser(
      'Validation User',
      'validation_user',
      'Validation123',
      'cashier',
    );

    getDb().prepare('DELETE FROM activity_logs').run();

    const before = getDb().prepare('SELECT * FROM users ORDER BY id').all();

    const attempts: Array<[string, ...any[]]> = [
      ['users:list', { search: 123 }],

      ['users:list-page', { limit: 0 }],

      ['users:list-page', { offset: -1 }],

      ['users:get-permissions', 0],

      [
        'users:set-permissions',
        {
          user_id: managed.id,
          permissions: [123],
        },
      ],

      [
        'users:create',
        {
          name: 'Invalid Role',
          username: 'invalid_role',
          password: 'Invalid123',
          role: 'superadmin',
        },
      ],

      [
        'users:create',
        {
          name: 'Invalid Password',
          username: 'invalid_password',
          password: ['Invalid123'],
          role: 'cashier',
        },
      ],

      [
        'users:update',
        {
          id: managed.id,
          name: managed.name,
          username: managed.username,
          role: 'superadmin',
          is_active: 1,
        },
      ],

      [
        'users:update',
        {
          id: managed.id,
          name: managed.name,
          username: managed.username,
          role: 'cashier',
          is_active: 2,
        },
      ],

      ['users:set-active', managed.id, 2],

      ['users:reset-password', 0, 'Reset9012'],

      ['users:reset-password', managed.id, ['Reset9012']],
    ];

    for (const [channel, ...args] of attempts) {
      const result = await invoke(event, channel, ...args);

      expect(result.success).toBe(false);
    }

    expect(getDb().prepare('SELECT * FROM users ORDER BY id').all()).toEqual(
      before,
    );

    expect(getDb().prepare('SELECT * FROM activity_logs').all()).toHaveLength(
      0,
    );
  });

  it.each(['logout', 'failed login'])(
    'clears the session after %s',
    async (action) => {
      const { event } = makeClient();
      const admin = await login(event);

      if (action === 'logout') {
        expect((await invoke(event, 'auth:logout')).success).toBe(true);
      } else {
        expect(
          (
            await invoke(event, 'auth:login', {
              username: 'admin',
              password: 'wrong',
            })
          ).success,
        ).toBe(false);
      }

      expect(
        (
          await invoke(event, 'users:list', {
            actor_id: admin.id,
          })
        ).success,
      ).toBe(false);
    },
  );

  it('does not share an admin session with another window or a child frame', async () => {
    const { event } = makeClient();
    const admin = await login(event);
    const other = makeClient();

    const child = {
      ...event,
      senderFrame: {},
    } as unknown as IpcMainInvokeEvent;

    const detached = {
      ...event,
      senderFrame: null,
    } as unknown as IpcMainInvokeEvent;

    for (const caller of [other.event, child, detached]) {
      expect(
        (
          await invoke(caller, 'users:list', {
            actor_id: admin.id,
          })
        ).success,
      ).toBe(false);
    }

    expect(
      (
        await invoke(child, 'auth:login', {
          username: 'admin',
          password: '1234',
        })
      ).success,
    ).toBe(false);

    expect((await invoke(child, 'auth:logout')).success).toBe(false);

    expect((await invoke(event, 'users:list')).success).toBe(true);
  });

  it.each(['role', 'active', 'password'])(
    'rechecks the admin after a %s change',
    async (change) => {
      const user = createUser(
        'Second Admin',
        'second_admin',
        'Second5678',
        'admin',
      );

      const { event } = makeClient();
      await login(event, user.username, 'Second5678');

      if (change === 'role') {
        updateUser({ ...user, role: 'cashier' });
      } else if (change === 'active') {
        setUserActive(user.id, 0);
      } else {
        resetUserPassword(user.id, 'Reset9012');
      }

      expect((await invoke(event, 'users:list', {})).success).toBe(false);
    },
  );

  it('keeps the session during hash routing and child-frame navigation', async () => {
    const { event, sender } = makeClient();
    await login(event);

    sender.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: true,
    });

    sender.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
    });

    expect((await invoke(event, 'users:list')).success).toBe(true);
  });

  it.each(['reload', 'crash', 'destroy'])(
    'clears the session after %s',
    async (action) => {
      const { event, sender } = makeClient();
      const admin = await login(event);

      if (action === 'reload') {
        sender.emit('did-start-navigation', {
          isMainFrame: true,
          isSameDocument: false,
        });
      } else {
        sender.emit(action === 'crash' ? 'render-process-gone' : 'destroyed');
      }

      expect(
        (
          await invoke(event, 'users:list', {
            actor_id: admin.id,
          })
        ).success,
      ).toBe(false);
    },
  );

  it('preserves legacy password migration and creates a valid session', async () => {
    getDb()
      .prepare(
        "UPDATE users SET password = 'Legacy1234' WHERE username = 'admin'",
      )
      .run();

    const { event } = makeClient();
    await login(event, 'admin', 'Legacy1234');

    expect(isPasswordHashed(findUserByUsername('admin')!.password)).toBe(true);

    expect((await invoke(event, 'users:list')).success).toBe(true);
  });

  it('bootstraps the first admin only when the database has no users', async () => {
    const db = getDb();

    db.prepare('DELETE FROM activity_logs').run();

    db.prepare('DELETE FROM users').run();

    const client = makeClient();

    const before = await invoke(client.event, 'auth:bootstrap-status');

    expect(before.needs_setup).toBe(true);

    const weak = await invoke(client.event, 'auth:bootstrap-admin', {
      name: 'Owner',

      username: 'owner',

      password: '1234',
    });

    expect(weak.success).toBe(false);

    const created = await invoke(client.event, 'auth:bootstrap-admin', {
      name: 'Owner',

      username: 'owner',

      password: 'Owner1234',
    });

    expect(created.success).toBe(true);

    expect(created.user.role).toBe('admin');

    const after = await invoke(client.event, 'auth:bootstrap-status');

    expect(after.needs_setup).toBe(false);

    const second = await invoke(client.event, 'auth:bootstrap-admin', {
      name: 'Second',

      username: 'second',

      password: 'Second1234',
    });

    expect(second.success).toBe(false);
  });

  it('lets newly created users login with their assigned password without forcing another change', async () => {
    const adminClient = makeClient();

    await login(adminClient.event);

    const created = await invoke(adminClient.event, 'users:create', {
      name: 'New Cashier',

      username: 'new_cashier',

      password: 'Cashier1234',

      role: 'cashier',
    });

    expect(created.success).toBe(true);

    const user = findUserByUsername('new_cashier')!;

    expect(Number(user.must_change_password)).toBe(0);

    const cashierClient = makeClient();

    const result = await invoke(cashierClient.event, 'auth:login', {
      username: 'new_cashier',

      password: 'Cashier1234',
    });

    expect(result.success).toBe(true);

    expect(result.requires_password_change).toBe(false);

    expect(result.user.username).toBe('new_cashier');
  });

  it('forces users with weak legacy passwords to choose a strong password', async () => {
    const db = getDb();

    db.prepare(
      `
    UPDATE users

    SET
      password = '1234',
      must_change_password = 0

    WHERE username = 'admin'
    `,
    ).run();

    const client = makeClient();

    const result = await invoke(client.event, 'auth:login', {
      username: 'admin',

      password: '1234',
    });

    expect(result.success).toBe(true);

    expect(result.requires_password_change).toBe(true);

    const blocked = await invoke(client.event, 'users:list');

    expect(blocked.success).toBe(false);

    expect(blocked.message).toContain('تغيير كلمة المرور');

    const weak = await invoke(client.event, 'auth:change-password', {
      password: 'abcdefgh',
    });

    expect(weak.success).toBe(false);

    const changed = await invoke(client.event, 'auth:change-password', {
      password: 'Admin5678',
    });

    expect(changed.success).toBe(true);

    expect((await invoke(client.event, 'users:list')).success).toBe(true);
  });

  it('rate limits repeated failed login attempts', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-09-22T10:00:00Z'));

      const client = makeClient();

      let lastResult: any = null;

      for (let index = 0; index < 5; index += 1) {
        lastResult = await invoke(client.event, 'auth:login', {
          username: 'admin',

          password: 'Wrong123',
        });
      }

      expect(lastResult.success).toBe(false);

      expect(Number(lastResult.retry_after_seconds)).toBeGreaterThan(0);

      const blockedCorrect = await invoke(client.event, 'auth:login', {
        username: 'admin',

        password: 'Admin1234',
      });

      expect(blockedCorrect.success).toBe(false);

      vi.advanceTimersByTime(31_000);

      const allowed = await invoke(client.event, 'auth:login', {
        username: 'admin',

        password: 'Admin1234',
      });

      expect(allowed.success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies configurable idle duration and disabled auto lock', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-11-12T10:00:00Z'));

      saveSessionSettings({
        auto_lock_enabled: true,
        idle_minutes: 5,
      });

      const client = makeClient();

      await login(client.event);

      const policy = await invoke(client.event, 'auth:touch');

      expect(policy).toMatchObject({
        success: true,
        idle_timeout_enabled: true,
        idle_timeout_seconds: 300,
      });

      // مرور 4 دقائق: الجلسة ما زالت فعالة.
      vi.advanceTimersByTime(4 * 60 * 1000);

      expect((await invoke(client.event, 'auth:touch')).success).toBe(true);

      // مرور 5 دقائق كاملة بدون نشاط: تنتهي الجلسة.
      vi.advanceTimersByTime(5 * 60 * 1000);

      const expired = await invoke(client.event, 'auth:touch');

      expect(expired.success).toBe(false);
      expect(expired.message).toContain('عدم الاستخدام');

      // دخول جديد وتعطيل القفل التلقائي.
      await login(client.event);

      saveSessionSettings({
        auto_lock_enabled: false,
        idle_minutes: 5,
      });

      const disabled = await invoke(client.event, 'auth:touch');

      expect(disabled).toMatchObject({
        success: true,
        idle_timeout_enabled: false,
        idle_timeout_seconds: 300,
      });

      // ساعتان بدون نشاط: الجلسة لا تنتهي بسبب الخمول.
      vi.advanceTimersByTime(2 * 60 * 60 * 1000);

      expect((await invoke(client.event, 'auth:touch')).success).toBe(true);

      // عند إعادة تشغيل القفل نستخدم المدة الحالية.
      saveSessionSettings({
        auto_lock_enabled: true,
        idle_minutes: 5,
      });

      expect(getSessionSettings().auto_lock_enabled).toBe(true);

      vi.advanceTimersByTime(5 * 60 * 1000);

      const expiredAgain = await invoke(client.event, 'auth:touch');

      expect(expiredAgain.success).toBe(false);
      expect(expiredAgain.message).toContain('عدم الاستخدام');
    } finally {
      saveSessionSettings(DEFAULT_SESSION_SETTINGS);
      vi.useRealTimers();
    }
  });

  it('expires idle sessions and lets real activity extend them', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-09-22T10:00:00Z'));

      const client = makeClient();

      await login(client.event);

      vi.advanceTimersByTime(14 * 60 * 1000);

      const touch = await invoke(client.event, 'auth:touch');

      expect(touch.success).toBe(true);

      /*
       * عدت 28 دقيقة من بداية
       * الجلسة، لكن فيه نشاط
       * في النص، إذًا Session
       * ما زالت سليمة.
       */
      vi.advanceTimersByTime(14 * 60 * 1000);

      expect((await invoke(client.event, 'users:list')).success).toBe(true);

      /*
       * بعدها 16 دقيقة بدون
       * أي نشاط.
       */
      vi.advanceTimersByTime(16 * 60 * 1000);

      const expired = await invoke(client.event, 'users:list');

      expect(expired.success).toBe(false);

      expect(expired.message).toContain('عدم الاستخدام');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expire the login session when Windows clock jumps forward', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-10-07T10:00:00Z'));

      const client = makeClient();

      await login(client.event);

      /*
       * Windows + شهر،
       * بدون مرور وقت Monotonic.
       */
      vi.setSystemTime(new Date('2026-11-07T10:00:00Z'));

      const result = await invoke(client.event, 'users:list');

      expect(result.success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expire the session because Windows clock changes', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-10-08T01:00:00Z'));

      const client = makeClient();

      await login(client.event);

      /*
       * Windows + شهر.
       * لم تمر 15 دقيقة
       * Monotonic.
       */
      vi.setSystemTime(new Date('2026-11-08T01:00:00Z'));

      const result = await invoke(client.event, 'users:list');

      expect(result.success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
