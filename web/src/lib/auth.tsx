import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, api, clearToken, getToken, setToken, setUnauthorizedHandler } from './api';

export type User = { id: number | string; name: string; username: string; role: string; isBoardMember: boolean };

type Auth = {
  status: 'loading' | 'guest' | 'user' | 'error';
  user: User | null;
  error: string;
  login: (username: string, password: string, remember: boolean) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => void;
};

const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Auth['status']>(getToken() ? 'loading' : 'guest');
  const [error, setError] = useState('');

  const reset = useCallback(() => {
    clearToken();
    setUser(null);
    setStatus('guest');
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const data = await api<{ user: User }>('/auth/me');
      setUser(data.user);
      setStatus('user');
    } catch (err) {
      // 401 بيخرّج المستخدم من setUnauthorizedHandler. أي عطل تاني مش سبب إننا نخرّجه.
      if (err instanceof ApiError && err.status === 401) return;
      setError((err as Error).message);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(reset);
    if (getToken()) void load();
  }, [load, reset]);

  const login = async (username: string, password: string, remember: boolean) => {
    const data = await api<{ token: string }>('/auth/login', { method: 'POST', body: { username, password } });
    setToken(data.token, remember);
    await load();
  };

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    reset();
  };

  return <AuthContext value={{ status, user, error, login, logout, retry: load }}>{children}</AuthContext>;
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth outside AuthProvider');
  return auth;
}
