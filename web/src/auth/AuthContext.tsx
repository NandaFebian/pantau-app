import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, getToken, onUnauthorized, setToken } from '@/lib/api';
import type { Permissions, User } from '@/lib/types';

interface AuthState {
  status: 'loading' | 'anonymous' | 'authenticated';
  user: User | null;
  perms: Permissions | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  /** Bisa edit nama kamera (UI lama: canManageDvr atau role admin/superadmin). */
  canEditCamera: boolean;
  isSuperadmin: boolean;
  isAdminRole: boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthState['status']>(getToken() ? 'loading' : 'anonymous');
  const [user, setUser] = useState<User | null>(null);
  const [perms, setPerms] = useState<Permissions | null>(null);

  const logout = useCallback(() => {
    if (getToken()) api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setToken('');
    setUser(null);
    setPerms(null);
    setStatus('anonymous');
    qc.clear();
  }, [qc]);

  const bootstrap = useCallback(async () => {
    try {
      const [me, p] = await Promise.all([api<User>('/api/auth/me'), api<Permissions>('/api/roles/me/permissions')]);
      setUser(me);
      setPerms(p);
      setStatus('authenticated');
    } catch {
      setToken('');
      setStatus('anonymous');
    }
  }, []);

  useEffect(() => {
    if (getToken()) bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const off = onUnauthorized(() => logout());
    return () => {
      off();
    };
  }, [logout]);

  const login = useCallback(
    async (username: string, password: string) => {
      const data = await api<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: { username, password } });
      setToken(data.token);
      await bootstrap();
    },
    [bootstrap],
  );

  const role = perms?.role || user?.role;
  const value: AuthState = {
    status,
    user,
    perms,
    login,
    logout,
    isSuperadmin: role === 'superadmin',
    isAdminRole: role === 'superadmin' || role === 'admin',
    canEditCamera: !!(perms?.canManageDvr || role === 'admin' || role === 'superadmin'),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth harus di dalam AuthProvider');
  return c;
}
