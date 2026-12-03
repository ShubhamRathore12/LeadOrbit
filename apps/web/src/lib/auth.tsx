import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, get, post, tokenStore } from './api';
import type { Feature, Me, User } from './types';

interface SignupInput { companyName: string; name: string; email: string; password: string }
interface AuthCtx {
  user: Me | null; loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (input: SignupInput) => Promise<void>;
  logout: () => void; refresh: () => Promise<void>;
  can: (...roles: User['role'][]) => boolean;
  hasFeature: (f: Feature) => boolean;
}
const Ctx = createContext<AuthCtx>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(!!tokenStore.get());
  const refresh = useCallback(async () => { setUser(await get<Me>('/auth/me')); }, []);
  useEffect(() => {
    if (!tokenStore.get()) return;
    // Only a real 401 means the session is gone. A deploy, a blip or a 429 must not log people out: retry with backoff.
    let cancelled = false;
    const attempt = (n: number) => refresh().then(() => !cancelled && setLoading(false)).catch((e) => {
      if (cancelled) return;
      if ((e instanceof ApiError && e.status === 401) || n >= 5) { if (e instanceof ApiError && e.status === 401) tokenStore.set(null); setLoading(false); return; }
      setTimeout(() => attempt(n + 1), Math.min(8000, 500 * 2 ** n));
    });
    attempt(0);
    return () => { cancelled = true; };
  }, [refresh]);
  // Plan/usage can change from anywhere (billing, another admin) — refresh when told to.
  useEffect(() => {
    const on = () => { if (tokenStore.get()) refresh().catch(() => {}); };
    window.addEventListener('lo:refresh-me', on);
    return () => window.removeEventListener('lo:refresh-me', on);
  }, [refresh]);

  const login = async (email: string, password: string) => {
    const res = await post<{ token: string }>('/auth/login', { email, password });
    tokenStore.set(res.token);
    await refresh();
  };
  const signup = async (input: SignupInput) => {
    const res = await post<{ token: string }>('/auth/signup', input);
    tokenStore.set(res.token);
    await refresh();
  };
  const logout = () => { tokenStore.set(null); setUser(null); location.href = '/login'; };
  const can = (...roles: User['role'][]) => !!user && roles.includes(user.role);
  const hasFeature = (f: Feature) => !!user?.org.features.includes(f);
  return <Ctx.Provider value={{ user, loading, login, signup, logout, refresh, can, hasFeature }}>{children}</Ctx.Provider>;
}
export const useAuth = () => useContext(Ctx);
export const refreshMe = () => window.dispatchEvent(new Event('lo:refresh-me'));
