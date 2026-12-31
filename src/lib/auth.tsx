import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { apiJson, logOut, setSandboxToken } from './firebase';
import { authClient } from './betterAuthClient';
import { publishAuthEvent, subscribeAuthEvents } from './sessionSync';
import type { MeResponse } from './types';
import type { RoleKey } from '../domain/policyEngine';
import type { SignupRole } from '../domain/signupRoles';

interface MfaPending {
  email: string;
  password: string;
  refCode: string;
}

/** UX-only pricing intent forwarded to sign-up/resend; never contains a price. */
export interface SignupIntentPayload {
  plan?: string;
  cycle?: string;
  currency?: string;
}

interface AuthContextValue {
  loading: boolean;
  authenticating: boolean;
  me: MeResponse | null;
  error: string | null;
  refreshMe: () => Promise<MeResponse | null>;
  signInEmail: (email: string, password: string, refCode?: string, code?: string) => Promise<MeResponse | null>;
  mfaPending: MfaPending | null;
  submitMfaCode: (code: string) => Promise<MeResponse | null>;
  clearMfaPending: () => void;
  signUpEmail: (
    displayName: string,
    email: string,
    password: string,
    refCode?: string,
    role?: SignupRole,
    plan?: SignupIntentPayload,
  ) => Promise<MeResponse | 'verification_sent' | null>;
  verifySignupCode: (email: string, code: string) => Promise<boolean>;
  resendVerificationEmail: (email: string, plan?: SignupIntentPayload) => Promise<boolean>;
  sendResetEmail: (email: string) => Promise<boolean>;
  resetPassword: (token: string, password: string) => Promise<boolean>;
  startSandbox: (persona?: RoleKey) => Promise<MeResponse | null>;
  switchSandboxPersona: (persona: RoleKey) => Promise<void>;
  resetSandbox: () => Promise<void>;
  signOutAll: () => Promise<void>;
  clearError: () => void;
}

type AuthStatus = 'loading' | 'anonymous' | 'authenticated' | 'expired';

interface AuthState {
  status: AuthStatus;
  authenticating: boolean;
  me: MeResponse | null;
  error: string | null;
  mfaPending: MfaPending | null;
}

type AuthAction =
  | { type: 'auth_start' }
  | { type: 'auth_end' }
  | { type: 'success'; me: MeResponse }
  | { type: 'error'; message: string | null; clearMe?: boolean }
  | { type: 'mfa_required'; pending: MfaPending }
  | { type: 'mfa_clear' }
  | { type: 'sign_out' }
  | { type: 'expired'; message?: string }
  | { type: 'clear_error' };

const initialState: AuthState = {
  status: 'loading',
  authenticating: false,
  me: null,
  error: null,
  mfaPending: null,
};

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'auth_start':
      return { ...state, authenticating: true, error: null };
    case 'auth_end':
      return { ...state, authenticating: false };
    case 'success':
      return {
        ...state,
        status: 'authenticated',
        authenticating: false,
        me: action.me,
        error: null,
        mfaPending: null,
      };
    case 'error':
      return {
        ...state,
        status: action.clearMe ? 'anonymous' : state.status,
        authenticating: false,
        me: action.clearMe ? null : state.me,
        error: action.message,
      };
    case 'mfa_required':
      return { ...state, authenticating: false, error: null, mfaPending: action.pending };
    case 'mfa_clear':
      return { ...state, mfaPending: null };
    case 'sign_out':
      return { ...initialState, status: 'anonymous' };
    case 'expired':
      return {
        ...initialState,
        status: 'expired',
        error: action.message ?? 'Your session has expired. Please sign in again.',
      };
    case 'clear_error':
      return { ...state, error: null };
    default:
      return state;
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, initialState);
  const mountedRef = useRef(true);
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshMe = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const data = await apiJson<MeResponse>('/api/v1/me');
      lastRefreshRef.current = Date.now();
      if (mountedRef.current) dispatch({ type: 'success', me: data });
      return data;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (mountedRef.current) {
        if (status === 401 || status === 403) setSandboxToken(null);
        dispatch({
          type: 'error',
          message:
            status === 401
              ? null
              : err instanceof Error
                ? err.message
                : 'Unable to verify session.',
          clearMe: true,
        });
      }
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    void refreshMe().finally(() => {
      if (active && mountedRef.current) dispatch({ type: 'auth_end' });
    });
    return () => {
      active = false;
    };
  }, [refreshMe]);

  useEffect(() => {
    const onExpired = () => {
      setSandboxToken(null);
      if (mountedRef.current) dispatch({ type: 'expired' });
      publishAuthEvent('expired');
    };
    window.addEventListener('tessera:session-expired', onExpired);
    return () => window.removeEventListener('tessera:session-expired', onExpired);
  }, []);

  useEffect(() => {
    return subscribeAuthEvents((event) => {
      if (!mountedRef.current) return;
      if (event.type === 'logout') dispatch({ type: 'sign_out' });
      else dispatch({ type: 'expired' });
    });
  }, []);

  useEffect(() => {
    const expiresAt = state.me?.session?.expiresAt;
    if (!expiresAt || state.me?.actor.isSandbox) return;
    const remainingMs = new Date(expiresAt).getTime() - Date.now();
    if (!Number.isFinite(remainingMs)) return;
    const timer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      dispatch({ type: 'expired' });
      publishAuthEvent('expired');
    }, Math.max(0, remainingMs));
    return () => window.clearTimeout(timer);
  }, [state.me?.session?.expiresAt, state.me?.actor.isSandbox]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const expiresAt = state.me?.session?.expiresAt;
      if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) {
        dispatch({ type: 'expired' });
        publishAuthEvent('expired');
        return;
      }
      if (state.me && !state.me.actor.isSandbox && Date.now() - lastRefreshRef.current > 5 * 60 * 1000) {
        void refreshMe();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [state.me, refreshMe]);

  const signInEmail = useCallback(
    async (email: string, password: string, refCode?: string, code?: string): Promise<MeResponse | null> => {
      dispatch({ type: 'auth_start' });
      try {
        setSandboxToken(null);
        const result = await authClient.signIn.email(
          { email, password },
          code ? { headers: { 'x-mfa-code': code } } : undefined,
        );
        const signInError = (result as { error?: { message?: string; code?: string } }).error;
        if (signInError) {
          if (signInError.code === 'MFA_REQUIRED' || signInError.code === 'INVALID_MFA_CODE') {
            if (mountedRef.current) {
              dispatch({ type: 'mfa_required', pending: { email, password, refCode: refCode || '' } });
              if (signInError.code === 'INVALID_MFA_CODE') {
                dispatch({ type: 'error', message: signInError.message || 'Invalid authenticator code.' });
              }
            }
            return null;
          }
          throw new Error(signInError.message || 'Unable to sign in.');
        }
        return await refreshMe();
      } catch (err) {
        if (mountedRef.current) {
          dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to sign in.' });
        }
        return null;
      } finally {
        if (mountedRef.current) dispatch({ type: 'auth_end' });
      }
    },
    [refreshMe],
  );

  const submitMfaCode = useCallback(
    async (code: string): Promise<MeResponse | null> => {
      const pending = state.mfaPending;
      if (!pending) return null;
      const result = await signInEmail(pending.email, pending.password, pending.refCode, code);
      if (result && mountedRef.current) dispatch({ type: 'mfa_clear' });
      return result;
    },
    [signInEmail, state.mfaPending],
  );

  const clearMfaPending = useCallback(() => {
    dispatch({ type: 'mfa_clear' });
  }, []);

  const signUpEmail = useCallback(
    async (
      displayName: string,
      email: string,
      password: string,
      refCode?: string,
      role: SignupRole = 'member',
      plan?: SignupIntentPayload,
    ): Promise<MeResponse | 'verification_sent' | null> => {
      dispatch({ type: 'auth_start' });
      try {
        setSandboxToken(null);
        const data = await apiJson<{ token?: string; accepted?: boolean }>('/api/public/auth/sign-up', {
          method: 'POST',
          body: JSON.stringify({
            fullName: displayName,
            email,
            password,
            role,
            ref: refCode || '',
            ...(plan?.plan ? { plan: plan.plan, cycle: plan.cycle, currency: plan.currency } : {}),
          }),
        });
        if (!data.token) return 'verification_sent';
        return await refreshMe();
      } catch (err) {
        if (mountedRef.current) {
          dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to create your account.' });
        }
        return null;
      } finally {
        if (mountedRef.current) dispatch({ type: 'auth_end' });
      }
    },
    [refreshMe],
  );

  /** Confirms the emailed one-time code. The caller then signs in with the
   *  credentials it already holds in component memory; nothing is persisted. */
  const verifySignupCode = useCallback(async (email: string, code: string): Promise<boolean> => {
    dispatch({ type: 'auth_start' });
    try {
      await apiJson('/api/public/auth/verify-email/code', {
        method: 'POST',
        body: JSON.stringify({ email, code }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) {
        dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to verify your email.' });
      }
      return false;
    } finally {
      if (mountedRef.current) dispatch({ type: 'auth_end' });
    }
  }, []);

  /** Public resend for the sign-up verification step (code + fallback link). */
  const resendVerificationEmail = useCallback(async (email: string, plan?: SignupIntentPayload): Promise<boolean> => {
    dispatch({ type: 'auth_start' });
    try {
      await apiJson('/api/public/auth/verify-email/resend', {
        method: 'POST',
        body: JSON.stringify({
          email,
          ...(plan?.plan ? { plan: plan.plan, cycle: plan.cycle, currency: plan.currency } : {}),
        }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) {
        dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to resend the verification email.' });
      }
      return false;
    } finally {
      if (mountedRef.current) dispatch({ type: 'auth_end' });
    }
  }, []);

  const sendResetEmail = useCallback(async (email: string): Promise<boolean> => {
    dispatch({ type: 'auth_start' });
    try {
      await apiJson('/api/public/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) {
        dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to send password reset email.' });
      }
      return false;
    } finally {
      if (mountedRef.current) dispatch({ type: 'auth_end' });
    }
  }, []);

  const resetPassword = useCallback(async (token: string, password: string): Promise<boolean> => {
    dispatch({ type: 'auth_start' });
    try {
      await apiJson('/api/public/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      return true;
    } catch (err) {
      if (mountedRef.current) {
        dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to reset your password.' });
      }
      return false;
    } finally {
      if (mountedRef.current) dispatch({ type: 'auth_end' });
    }
  }, []);

  const startSandbox = useCallback(
    async (persona: RoleKey = 'org_admin'): Promise<MeResponse | null> => {
      dispatch({ type: 'auth_start' });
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
        setSandboxToken(data.token);
        return await refreshMe();
      } catch (err) {
        if (mountedRef.current) {
          dispatch({ type: 'error', message: err instanceof Error ? err.message : 'Unable to start demonstration workspace.' });
        }
        return null;
      } finally {
        if (mountedRef.current) dispatch({ type: 'auth_end' });
      }
    },
    [refreshMe],
  );

  const switchSandboxPersona = useCallback(
    async (persona: RoleKey) => {
      dispatch({ type: 'auth_start' });
      try {
        const data = await apiJson<{ token: string }>('/api/sandbox/role', {
          method: 'POST',
          body: JSON.stringify({ persona }),
        });
        setSandboxToken(data.token);
        await refreshMe();
      } finally {
        if (mountedRef.current) dispatch({ type: 'auth_end' });
      }
    },
    [refreshMe],
  );

  const resetSandbox = useCallback(async () => {
    dispatch({ type: 'auth_start' });
    try {
      await apiJson('/api/sandbox/reset', { method: 'POST' });
      await refreshMe();
    } finally {
      if (mountedRef.current) dispatch({ type: 'auth_end' });
    }
  }, [refreshMe]);

  const signOutAll = useCallback(async () => {
    await authClient.signOut().catch((e) => console.error('[Tessera] Better Auth sign-out failed:', e));
    await logOut().catch((e) => console.error('[Tessera] sign-out failed:', e));
    if (mountedRef.current) dispatch({ type: 'sign_out' });
    publishAuthEvent('logout');
  }, []);

  const clearError = useCallback(() => dispatch({ type: 'clear_error' }), []);

  return (
    <AuthContext.Provider
      value={{
        loading: state.status === 'loading',
        authenticating: state.authenticating,
        me: state.me,
        error: state.error,
        refreshMe,
        signInEmail,
        signUpEmail,
        verifySignupCode,
        resendVerificationEmail,
        sendResetEmail,
        resetPassword,
        startSandbox,
        switchSandboxPersona,
        resetSandbox,
        signOutAll,
        clearError,
        mfaPending: state.mfaPending,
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
