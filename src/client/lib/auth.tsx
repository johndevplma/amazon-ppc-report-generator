import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, UNAUTHORIZED_EVENT } from './api';

export type Role = 'sysad' | 'admin' | 'user';
export interface Me {
  id: number;
  email: string;
  name: string | null;
  role: Role;
}

const AuthContext = createContext<Me | null>(null);

export function useMeQuery() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<Me>('/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
  });
}

/**
 * Forget the signed-in user and every cached response, so the login page shows at once and nothing from the
 * previous user survives. `['me']` is set (not removed) so App's mounted `useMeQuery` observer hears it:
 * removing it, as `qc.clear()` did, leaves that observer holding the old user until a reload.
 */
export function endSession(qc: QueryClient) {
  void qc.cancelQueries();
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
  qc.getMutationCache().clear();
  qc.setQueryData(['me'], null);
}

export const SESSION_ENDED_NOTICE = 'Your session has ended. Sign in again to continue.';

/**
 * A 401 on any request while signed in (session expired or revoked) ends the session and returns the notice
 * to show on the login page. A 401 while signed out (the first `/me` check) is not an expiry and is ignored.
 */
export function useSessionExpiry() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const onUnauthorized = () => {
      if (!qc.getQueryData<Me | null>(['me'])) return;
      endSession(qc);
      setNotice(SESSION_ENDED_NOTICE);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [qc]);
  return [notice, setNotice] as const;
}

export function AuthProvider({ me, children }: { me: Me; children: ReactNode }) {
  return <AuthContext.Provider value={me}>{children}</AuthContext.Provider>;
}

/** The signed-in user. Only use inside the authenticated app shell. */
export function useMe(): Me {
  const me = useContext(AuthContext);
  if (!me) throw new Error('useMe outside AuthProvider');
  return me;
}

export const canManageUsers = (me: Me) => me.role === 'admin' || me.role === 'sysad';
