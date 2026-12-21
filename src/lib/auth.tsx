import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  apiJson,
  getSandboxToken,
  getSsoSessionToken,
  logOut,
  requestPasswordReset,
  resendVerificationEmail,
  setSandboxToken,
  setSsoSessionToken,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from './firebase';
import type { MeResponse } from './types';
import type { RoleKey } from '../domain/policyEngine';

function mapFirebaseAuthError(err: unknown, fallback: string): string {
  const code = (err as { code?: string })?.code;
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing authentication.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/operation-not-allowed':
      return 'Email-and-password sign-in is currently disabled in Firebase Console. Enable the Email/Password provider in Firebase Authentication, or use Google Sign-In or Enterprise SSO.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password. Please verify your credentials or reset your password.';
    case 'auth/email-already-in-use':
      return 'An account already exists for this email address. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 8 characters with mixed letters, numbers, and a symbol.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes before trying again.';
    default:
      return err instanceof Error ? err.message : fallback;
  }
}

interface AuthContextValue {
  loading: boolean;
  authenticating: boolean;
  me: MeResponse | null;
  error: string | null;
  refreshMe: () => Promise<MeResponse | null>;
  signInGoogle: () => Promise<MeResponse | null>;
  signInEmail: (email: string, password: string, refCode?: string) => Promise<MeResponse | null>;
  signUpEmail: (displayName: string, email: string, password: string, refCode?: string) => Promise<MeResponse | null>;
  sendResetEmail: (email: string) => Promise<boolean>;
  resendVerification: () => Promise<boolean>;
  startSandbox: (persona?: RoleKey) => Promise<MeResponse | null>;
  switchSandboxPersona: (persona: RoleKey) => Promise<void>;
  resetSandbox: () => Promise<void>;
  signOutAll: () => Promise<void>;
  completeSso: (sessionToken: string) => Promise<MeResponse | null>;
  mfaChallenge: string | null;
  verifyMfaCode: (code: string, challengeTokenOverride?: string) => Promise<MeResponse | null>;
  cancelMfa: () => void;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticating, setAuthenticating] = useState(false);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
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
    if (!auth.currentUser && !getSandboxToken() && !getSsoSessionToken()) {
      if (mountedRef.current) setMe(null);
      return null;
    }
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
        // A rejected bearer token can never recover; drop it so it cannot shadow
        // a subsequent Firebase or WorkOS sign-in. Keep tokens on transient
        // network/5xx failures so a retry/refresh can still succeed.
        if (status === 401 || status === 403) {
          setSandboxToken(null);
          setSsoSessionToken(null);
        }
        setError(
          status === 401
            ? 'Your session has expired. Please sign in again.'
            : err instanceof Error
              ? err.message
              : 'Unable to verify session.',
        );
      }
      return null;
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      // Restore any persisted session (WorkOS SSO session token in sessionStorage,
      // in-memory sandbox token, or Firebase user) before marking auth initialized.
      // Previously a present SSO token skipped refreshMe() and bounced refreshed
      // tabs back to the sign-in screen.
      if (fbUser || getSandboxToken() || getSsoSessionToken()) {
        await refreshMe();
      } else if (mountedRef.current) {
        setMe(null);
      }
      if (mountedRef.current) setLoading(false);
    });
    return () => unsub();
  }, [refreshMe]);

  const signInGoogle = useCallback(async (): Promise<MeResponse | null> => {
    setAuthenticating(true);
    setError(null);
    try {
      setSandboxToken(null);
      setSsoSessionToken(null);
      await signInWithGoogle();
      const loaded = await refreshMe();
      return loaded;
    } catch (err) {
      if (mountedRef.current) setError(mapFirebaseAuthError(err, 'Google sign-in could not be completed.'));
      return null;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, [refreshMe]);

  // WorkOS User Management is the primary email/password provider.
  // Firebase is only used when WorkOS is not configured (503).
  const signInEmail = useCallback(async (email: string, password: string, refCode?: string): Promise<MeResponse | null> => {
    setAuthenticating(true);
    setError(null);
    try {
      setSandboxToken(null);
      setSsoSessionToken(null);
      setMfaChallenge(null);
      try {
        const data = await apiJson<{ token?: string; mfaRequired?: boolean; challengeToken?: string }>('/api/v1/auth/workos/password/sign-in', {
          method: 'POST',
          body: JSON.stringify({ email, password, ref: refCode || '' }),
        });
        if (data.mfaRequired && data.challengeToken) {
          if (mountedRef.current) setMfaChallenge(data.challengeToken);
          return null;
        }
        if (!data.token) throw new Error('Sign-in did not return a session token.');
        setSsoSessionToken(data.token);
      } catch (err) {
        if ((err as { status?: number })?.status === 503) {
          await signInWithEmail(email, password);
        } else {
          throw err;
        }
      }
      return await refreshMe();
    } catch (err) {
      if (mountedRef.current) setError(mapFirebaseAuthError(err, err instanceof Error ? err.message : 'Unable to sign in with email and password.'));
      return null;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, [refreshMe]);

  const signUpEmail = useCallback(async (displayName: string, email: string, password: string, refCode?: string): Promise<MeResponse | null> => {
    setAuthenticating(true);
    setError(null);
    try {
      setSandboxToken(null);
      setSsoSessionToken(null);
      setMfaChallenge(null);
      const [firstName, ...rest] = displayName.trim().split(/\s+/);
      try {
        const data = await apiJson<{ token?: string; mfaRequired?: boolean; challengeToken?: string }>('/api/v1/auth/workos/password/sign-up', {
          method: 'POST',
          body: JSON.stringify({ email, password, firstName, lastName: rest.join(' '), ref: refCode || '' }),
        });
        if (data.mfaRequired && data.challengeToken) {
          if (mountedRef.current) setMfaChallenge(data.challengeToken);
          return null;
        }
        if (!data.token) throw new Error('Account created, but sign-in did not return a session token.');
        setSsoSessionToken(data.token);
      } catch (err) {
        if ((err as { status?: number })?.status === 503) {
          await signUpWithEmail(displayName, email, password);
        } else {
          throw err;
        }
      }
      return await refreshMe();
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : mapFirebaseAuthError(err, 'Unable to create account.'));
      return null;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, [refreshMe]);

  const sendResetEmail = useCallback(async (email: string): Promise<boolean> => {
    setAuthenticating(true);
    setError(null);
    try {
      try {
        await apiJson('/api/v1/auth/workos/password/reset', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
      } catch (err) {
        // WorkOS is the primary email/password provider; only fall back to
        // Firebase when WorkOS is not configured on this deployment.
        if ((err as { status?: number })?.status === 503) {
          await requestPasswordReset(email);
        } else {
          throw err;
        }
      }
      return true;
    } catch (err) {
      if (mountedRef.current) setError(mapFirebaseAuthError(err, err instanceof Error ? err.message : 'Unable to send password reset email.'));
      return false;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, []);

  const resendVerification = useCallback(async (): Promise<boolean> => {
    setAuthenticating(true);
    setError(null);
    try {
      await resendVerificationEmail();
      return true;
    } catch (err) {
      if (mountedRef.current) setError(mapFirebaseAuthError(err, 'Unable to resend verification email.'));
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
        setMfaChallenge(null);
        setSandboxToken(data.token);
        const loaded = await refreshMe();
        return loaded;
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
    setSandboxToken(null);
    setSsoSessionToken(null);
    if (auth.currentUser) {
      await logOut().catch((e) => console.error('[Tessera] sign-out failed:', e));
    }
    if (mountedRef.current) {
      setMe(null);
      setError(null);
      setMfaChallenge(null);
    }
  }, []);

  // Completes a WorkOS SSO redirect: stores the short-lived session JWT and
  // loads the authenticated profile.
  const completeSso = useCallback(
    async (sessionToken: string): Promise<MeResponse | null> => {
      setAuthenticating(true);
      setError(null);
      try {
        setSandboxToken(null);
        setSsoSessionToken(sessionToken);
        const loaded = await refreshMe();
        if (!loaded) setSsoSessionToken(null);
        return loaded;
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : 'SSO session could not be verified.');
        return null;
      } finally {
        if (mountedRef.current) setAuthenticating(false);
      }
    },
    [refreshMe],
  );

  const clearError = useCallback(() => setError(null), []);

  const verifyMfaCode = useCallback(async (code: string, challengeTokenOverride?: string): Promise<MeResponse | null> => {
    const challengeToken = challengeTokenOverride || mfaChallenge;
    if (!challengeToken) {
      setError('Your verification session expired. Please sign in again.');
      return null;
    }
    setAuthenticating(true);
    setError(null);
    try {
      const data = await apiJson<{ token: string }>('/api/v1/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeToken, code }),
      });
      setSandboxToken(null);
      setSsoSessionToken(data.token);
      if (mountedRef.current) setMfaChallenge(null);
      return await refreshMe();
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to verify authenticator code.');
      }
      return null;
    } finally {
      if (mountedRef.current) setAuthenticating(false);
    }
  }, [mfaChallenge, refreshMe]);

  const cancelMfa = useCallback(() => {
    setMfaChallenge(null);
    setError(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticating,
        me,
        error,
        refreshMe,
        signInGoogle,
        signInEmail,
        signUpEmail,
        sendResetEmail,
        resendVerification,
        startSandbox,
        switchSandboxPersona,
        resetSandbox,
        signOutAll,
        completeSso,
        mfaChallenge,
        verifyMfaCode,
        cancelMfa,
        clearError,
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
