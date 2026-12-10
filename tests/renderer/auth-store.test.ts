import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../src/renderer/store/auth.store';
import type { PermissionKey } from '../../src/shared/permissions';

describe('auth store permission refresh', () => {
  beforeEach(() => {
    useAuthStore.getState().clearLocalSession();
  });

  function login(permissions?: PermissionKey[]) {
    useAuthStore.getState().login({
      id: 1,
      name: 'Test User',
      username: 'test-user',
      role: 'cashier',
      permissions,
    });
  }

  it('preserves state identity for unchanged permissions', () => {
    login(['dashboard.view', 'sales.use']);

    const before = useAuthStore.getState();
    const listener = vi.fn();
    const unsubscribe = useAuthStore.subscribe(listener);

    try {
      before.setPermissions(['dashboard.view', 'sales.use']);

      expect(useAuthStore.getState()).toBe(before);
      expect(useAuthStore.getState().user).toBe(before.user);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('ignores permission ordering and duplicate entries', () => {
    login(['dashboard.view', 'sales.use']);

    const before = useAuthStore.getState();

    before.setPermissions(['sales.use', 'dashboard.view', 'sales.use']);

    expect(useAuthStore.getState()).toBe(before);
  });

  it('applies newly granted permissions', () => {
    login(['dashboard.view']);

    const before = useAuthStore.getState();

    before.setPermissions(['dashboard.view', 'sales.use']);

    const after = useAuthStore.getState();

    expect(after.user).not.toBe(before.user);
    expect(after.user?.permissions).toEqual(['dashboard.view', 'sales.use']);
    expect(after.isAuthenticated).toBe(true);
  });

  it('applies revoked permissions immediately', () => {
    login(['dashboard.view', 'sales.use']);

    useAuthStore.getState().setPermissions(['dashboard.view']);

    expect(useAuthStore.getState().user?.permissions).toEqual([
      'dashboard.view',
    ]);
  });

  it('distinguishes missing permissions from an explicit empty list', () => {
    login();

    useAuthStore.getState().setPermissions([]);

    expect(useAuthStore.getState().user?.permissions).toEqual([]);
  });

  it('does not recreate a logged out session', () => {
    const before = useAuthStore.getState();

    before.setPermissions(['dashboard.view']);

    expect(useAuthStore.getState()).toBe(before);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('does not retain the incoming permission array by reference', () => {
    login(['dashboard.view']);

    const permissions: PermissionKey[] = ['dashboard.view', 'sales.use'];

    useAuthStore.getState().setPermissions(permissions);

    permissions.pop();

    expect(useAuthStore.getState().user?.permissions).toEqual([
      'dashboard.view',
      'sales.use',
    ]);
  });
});
