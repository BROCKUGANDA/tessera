import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const signInWithEmail = (email: string, password: string) =>
  signInWithEmailAndPassword(auth, email.trim(), password);
export const signUpWithEmail = async (displayName: string, email: string, password: string) => {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() }).catch(() => undefined);
  }
  await sendEmailVerification(cred.user).catch(() => undefined);
  return cred;
};
export const requestPasswordReset = (email: string) => sendPasswordResetEmail(auth, email.trim());
export const resendVerificationEmail = async () => {
  if (!auth.currentUser) throw new Error('No active signed-in user.');
  await sendEmailVerification(auth.currentUser);
};
export const logOut = () => signOut(auth);

// In-memory-only sandbox bearer token (NEVER stored in localStorage/sessionStorage).
let sandboxTokenMemory: string | null = null;

export function setSandboxToken(token: string | null): void {
  sandboxTokenMemory = token;
}

export function getSandboxToken(): string | null {
  return sandboxTokenMemory;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  await auth.authStateReady();
  const user = auth.currentUser;
  if (user && !sandboxTokenMemory) {
    const token = await user.getIdToken();
    headers.set('Authorization', `Bearer ${token}`);
  } else if (sandboxTokenMemory) {
    headers.set('Authorization', `Bearer ${sandboxTokenMemory}`);
  }

  return fetch(input, { ...init, headers });
}

export async function apiJson<T>(input: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(input, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number; details?: unknown };
    err.status = res.status;
    err.details = data;
    throw err;
  }
  return data as T;
}

export async function apiDownload(url: string, fallbackFilename: string): Promise<void> {
  const res = await apiFetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof (err as { error?: unknown }).error === 'string' ? (err as { error: string }).error : `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="?([^"]+)"?/i);
  a.download = match?.[1] || fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
}
