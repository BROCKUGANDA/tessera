import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { apiJson, logOut, setSandboxToken, setSsoSessionToken } from './firebase';
import type { MeResponse } from './types';
import type { RoleKey } from '../domain/policyEngine';

interface AuthContextValue {
  loading: boolean;
  authenticating: boolean;
  me: MeResponse | null;
  error: string | null;
  refreshMe: () => Promise<MeResponse | null>;
  signInEmail: (email: string, password: string, refCode?: string, code?: string) => Promise<MeResponse | null>;
  mfaPending: { email: string; password: string; refCode: string } | null;
  submitMfaCode: (code: string) => Promise<MeResponse | null>;
  clearMfaPending: () => void;
  signUpEmail: (
    displayName: string,
    email: string,
    password: string,
    refCode?: string,
    accountType?: 'organization' | 'individual',
  ) => Promise<MeResponse | 'verification_sent' | null>;
  sendResetEmail: (email: string) => Promise<boolean>;
  resetPassword: (token: string, password: string) => Promise<boolean>;
  startSandbox: (persona?: RoleKey) => Promise<MeResponse | null>;
  switchSandboxPersona: (persona: RoleKey) => Promise<void>;
  resetSandbox: () => Promise<void>;
  signOutAll: () => Promise<void>;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticating, setAuthenticating] = useState(false);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mfaPending, setMfaPending] = useState<{ email: string; password: string; refCode: string } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onExpired = () => {
      setSandboxToken(null);
      setSsoSessionToken(null);
      if (mountedRef.current) {
        setMe(null);
        setError('Your session has expired. Please sign in again.');
      }
    };
    window.addEventListener('tessera:session-expired', onExpired);
    return () => window.removeEventListener('tessera:session-expired', onExpired);
  }, []);

  const refreshMe = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const data = await apiJson<MeResponse>('/api/v1/me');
      if (mountedRef.current) {
        setMe(data);
        setError(null);
      }
      return data;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (mountedRef.current) {
        setMe(null);
        if (status === 401 || status === 403) {
          setSandboxToken(null);
          setSsoSessionToken(null);
        }
        setError(
          status === 401
            ? null
            : err instanceof Error
              ? err.message
              : 'Unable to verify session.',
        );
      }
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    void refreshMe().finally(() => {
      if (active && mountedRef.current) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [refreshMe]);

  const signInEmail = useCallback(
    async (email: string, password: string, refCode?: string, code?: string): Promise<MeResponse | null> => {
      setAuthenticating(true);
      setError(null);
      try {
        setSandboxToken(null);
        setSsoSessionToken(null);
        const data = await apiJson<{ token?: string; mfaRequired?: boolean }>('/api/public/auth/sign-in', {
          method: 'POST',
          body: JSON.stringify({ email, password, ref: refCode || '', ...(code ? { code } : {}) }),
        });
        if (!data.token) throw new Error('Sign-in did not return a session token.');
        setSsoSessionToken(data.token);
        return await refreshMe();
      } catch (err) {
        const details = (err as { details?: { mfaRequired?: boolean } })?.details;
        if (details?.mfaRequired) {
          if (mountedRef.current) setMfaPending({ email, password, refCode: refCode || '' });
          setAuthenticating(false);
          return null;
        }
        if (mountedRef.current) setError(err instanceof Error ? err.message : 'Unable to sign in.');
        return null;
      } finally {
        if (mountedRef.current) setAuthenticating(false);
      }
    },
    [refreshMe],
  );

  const submitMfaCode = useCallback(
    async (code: string): Promise<MeResponse | null> => {
      const pending = mfaPending;
      if (!pending) return null;
      const result = await signInEmail(pending.email, pending.password, pending.refCode, code);
      if (result) setMfaPending(null);
      return result;
    },
    [signInEmail, mfaPending],
  );

  const clearMfaPending = useCallback(() => {
    setMfaPending(null);
  }, []);

  const signUpEmail = useCallback(
    async (
      displayName: string,
      email: string,
      password: string,
      refCode?: string,
      accountType: 'organization' | 'individual' = 'organization',
    ): Promise<MeResponse | 'verification_sent' | null> => {
      setAuthenticating(true);
      setError(null);
      try {
        setSandboxToken(null);
        setSsoSessionToken(null);
        const data = await apiJson<{ token?: string; accepted?: boolean }>('/api/public/auth/sign-up', {
          method: 'POST',
          body: JSON.stringify({ fullName: displayName, email, password, accountType, ref: refCode || '' }),
        });
        if (!data.token) return 'verification_sent';
        setSsoSessionToken(data.token);
        return await refreshMe();
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : 'Unable to create your account.');
        return null;
      } finally {
        if (mountedRef.current) setAuthenticating(false);
      }
    },
    [refreshMe],
  );

  const sendResetEmail = useCallback(async (email: string): Promise<boolean> => {
    setAuthenticating(true);
    setError(null);
    try {
      await apiJson('/api/public/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : 'Unable to send password reset email.');
      return false;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, []);

  const resetPassword = useCallback(async (token: string, password: string): Promise<boolean> => {
    setAuthenticating(true);
    setError(null);
    try {
      await apiJson('/api/public/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : 'Unable to reset your password.');
      return false;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, []);

  const startSandbox = useCallback(
    async (persona: RoleKey = 'org_admin'): Promise<MeResponse | null> => {
      setAuthenticating(true);
      setError(null);
      try {
        const res = await fetch('/api/sandbox/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ persona }),
        });
        const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
        if (!res.ok || !data.token) {
          throw new Error(data.error || 'Unable to start demonstration workspace.');
        }
        setSsoSessionToken(null);
        setSandboxToken(data.token);
        return await refreshMe();
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to start demonstration workspace.');
        }
        return null;
      } finally {
        if (mountedRef.current) setAuthenticating(false);
      }
    },
    [refreshMe],
  );

  const switchSandboxPersona = useCallback(
    async (persona: RoleKey) => {
      setAuthenticating(true);
      try {
        const data = await apiJson<{ token: string }>('/api/sandbox/role', {
          method: 'POST',
          body: JSON.stringify({ persona }),
        });
        setSandboxToken(data.token);
        await refreshMe();
      } finally {
        if (mountedRef.current) setAuthenticating(false);
      }
    },
    [refreshMe],
  );

  const resetSandbox = useCallback(async () => {
    setAuthenticating(true);
    try {
      await apiJson('/api/sandbox/reset', { method: 'POST' });
      await refreshMe();
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, [refreshMe]);

  const signOutAll = useCallback(async () => {
    // logOut() calls the server revoke endpoint before clearing the local tokens.
    await logOut().catch((e) => console.error('[Tessera] sign-out failed:', e));
    if (mountedRef.current) {
      setMe(null);
      setError(null);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticating,
        me,
        error,
        refreshMe,
        signInEmail,
        signUpEmail,
        sendResetEmail,
        resetPassword,
        startSandbox,
        switchSandboxPersona,
        resetSandbox,
        signOutAll,
        clearError,
        mfaPending,
        submitMfaCode,
        clearMfaPending,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
