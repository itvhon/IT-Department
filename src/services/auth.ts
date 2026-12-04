import {
  User,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import type { Technician } from '../types/cmms';
import { getApiCandidateUrls } from './apiOrigin';

export interface AuthUser {
  uid: string;
  email: string;
  username: string;
  displayName: Technician | string;
  photoURL: string;
  role: string;
}

export interface OperatorDirectoryEntry {
  email: string;
  label: string;
  role: 'IT Lead' | 'IT Operator';
  isAdmin: boolean;
}

export const ADMIN_EMAIL = 'aspalacios.ttc@gmail.com';

export const OPERATOR_DIRECTORY: OperatorDirectoryEntry[] = [
  {
    email: 'aspalacios.ttc@gmail.com',
    label: 'Primary IT Administrator',
    role: 'IT Lead',
    isAdmin: true,
  },
  {
    email: 'vhon@tristellar.com',
    label: 'Vhon',
    role: 'IT Operator',
    isAdmin: false,
  },
  {
    email: 'francis@tristellar.com',
    label: 'Francis',
    role: 'IT Operator',
    isAdmin: false,
  },
  {
    email: 'mac@tristellar.com',
    label: 'Mac',
    role: 'IT Operator',
    isAdmin: false,
  },
];

const OPERATOR_NAME_BY_EMAIL: Record<string, string> = {
  'aspalacios.ttc@gmail.com': 'Primary IT Administrator',
  'vhon@tristellar.com': 'Vhon',
  'francis@tristellar.com': 'Francis',
  'mac@tristellar.com': 'Mac',
};

let inMemoryToken: string | null = null;
let inMemoryUser: AuthUser | null = null;
let authReadyState = false;
let lastAuthRejectionNotice = '';
let activeProfileEnsurePromise: Promise<void> | null = null;
let activeProfileUid: string | null = null;

type AuthListener = (
  user: AuthUser | null,
  ready: boolean,
  rejectionReason?: string
) => void;
const authListeners = new Set<AuthListener>();

function normalizeFirebaseUser(fbUser: User): AuthUser {
  const email = (fbUser.email || '').trim();
  const emailLower = email.toLowerCase();
  const fallbackName = email ? email.split('@')[0] : 'IT Operator';
  const mappedName = OPERATOR_NAME_BY_EMAIL[emailLower];
  const displayName = (fbUser.displayName || mappedName || fallbackName)
    .trim()
    .slice(0, 80);
  const uid = fbUser.uid;
  const isAdmin = emailLower === ADMIN_EMAIL;
  return {
    uid,
    email,
    username:
      fallbackName.toLowerCase().replace(/[^a-z0-9_-]/g, '') || uid.slice(0, 12),
    displayName,
    photoURL: fbUser.photoURL || '',
    role: isAdmin ? 'IT Lead' : 'IT Operator',
  };
}

function notifyAuthListeners(): void {
  const userSnapshot = inMemoryUser;
  const readySnapshot = authReadyState;
  const notice = lastAuthRejectionNotice || undefined;
  authListeners.forEach((listener) => {
    listener(userSnapshot, readySnapshot, notice);
  });
}

async function ensureUserProfileDoc(fbUser: User, normalized: AuthUser): Promise<void> {
  const path = `users/${fbUser.uid}`;
  const userRef = doc(db, 'users', fbUser.uid);
  const nowIso = new Date().toISOString();

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: fbUser.uid,
        email: (normalized.email || `${fbUser.uid}@tristellar.local`).slice(0, 160),
        displayName: (normalized.displayName || 'IT Operator').slice(0, 80),
        photoURL: (normalized.photoURL || '').slice(0, 500),
        operatorName: (normalized.displayName || 'IT Operator').slice(0, 60),
        lastLoginAt: nowIso.slice(0, 40),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() as { createdAt?: unknown };
      await setDoc(
        userRef,
        {
          uid: fbUser.uid,
          email: (normalized.email || `${fbUser.uid}@tristellar.local`).slice(0, 160),
          displayName: (normalized.displayName || 'IT Operator').slice(0, 80),
          photoURL: (normalized.photoURL || '').slice(0, 500),
          operatorName: (normalized.displayName || 'IT Operator').slice(0, 60),
          lastLoginAt: nowIso.slice(0, 40),
          createdAt: existing?.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (msg.includes('offline') || msg.includes('network')) {
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function ensureUserProfileReady(): Promise<string | null> {
  const current = auth.currentUser;
  if (!current) return null;
  if (activeProfileUid === current.uid && activeProfileEnsurePromise) {
    await activeProfileEnsurePromise;
    return current.uid;
  }
  const normalized = normalizeFirebaseUser(current);
  activeProfileUid = current.uid;
  activeProfileEnsurePromise = ensureUserProfileDoc(current, normalized).catch((err) => {
    console.warn('User profile sync skipped:', err);
  });
  await activeProfileEnsurePromise;
  return current.uid;
}

onAuthStateChanged(auth, async (fbUser) => {
  if (!fbUser) {
    inMemoryToken = null;
    inMemoryUser = null;
    activeProfileUid = null;
    activeProfileEnsurePromise = null;
    authReadyState = true;
    notifyAuthListeners();
    return;
  }

  const normalized = normalizeFirebaseUser(fbUser);
  inMemoryUser = normalized;
  try {
    inMemoryToken = await fbUser.getIdToken();
  } catch {
    inMemoryToken = null;
  }

  activeProfileUid = fbUser.uid;
  activeProfileEnsurePromise = ensureUserProfileDoc(fbUser, normalized).catch((err) => {
    console.warn('User profile sync warning:', err);
  });

  authReadyState = true;
  notifyAuthListeners();
});

export function getAuthRejectionNotice(): string {
  return lastAuthRejectionNotice;
}

export function clearAuthRejectionNotice(): void {
  lastAuthRejectionNotice = '';
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export async function getFreshAuthToken(): Promise<string | null> {
  const current = auth.currentUser;
  if (!current) {
    inMemoryToken = null;
    return null;
  }
  try {
    const token = await current.getIdToken();
    inMemoryToken = token;
    return token;
  } catch {
    return inMemoryToken;
  }
}

export function getAuthUser(): AuthUser | null {
  return inMemoryUser;
}

export function subscribeAuthState(onChange: AuthListener): () => void {
  authListeners.add(onChange);
  onChange(inMemoryUser, authReadyState, lastAuthRejectionNotice || undefined);
  return () => {
    authListeners.delete(onChange);
  };
}

function mapFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Verify the email and password in Firebase Authentication.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled in Firebase Authentication.';
    case 'auth/too-many-requests':
      return 'Too many failed sign-in attempts. Wait a few minutes and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console (Authentication → Sign-in method → Email/Password).';
    case 'auth/network-request-failed':
      return 'Network error while contacting Firebase Authentication. Check your internet connection.';
    default:
      return err instanceof Error && err.message
        ? err.message
        : 'Unable to sign in with email and password.';
  }
}

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<AuthUser> {
  clearAuthRejectionNotice();
  const cleanedEmail = email.trim().toLowerCase();
  try {
    const credential = await signInWithEmailAndPassword(auth, cleanedEmail, password);
    const user = normalizeFirebaseUser(credential.user);
    inMemoryUser = user;
    inMemoryToken = await credential.user.getIdToken();
    activeProfileUid = credential.user.uid;
    activeProfileEnsurePromise = ensureUserProfileDoc(credential.user, user).catch(
      (err) => {
        console.warn('User profile sync warning:', err);
      }
    );
    await activeProfileEnsurePromise;
    authReadyState = true;
    notifyAuthListeners();
    return user;
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err));
  }
}

export async function sendOperatorPasswordReset(email: string): Promise<void> {
  const cleanedEmail = email.trim().toLowerCase();
  if (!cleanedEmail) {
    throw new Error('Enter your email address first to send a password reset link.');
  }
  try {
    await sendPasswordResetEmail(auth, cleanedEmail);
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err));
  }
}

export async function signOutOperator(preserveNotice = false): Promise<void> {
  if (!preserveNotice) {
    clearAuthRejectionNotice();
  }
  await signOut(auth);
  inMemoryToken = null;
  inMemoryUser = null;
  activeProfileUid = null;
  activeProfileEnsurePromise = null;
  notifyAuthListeners();
}

export async function authedApiFetch<T>(
  apiPath: string,
  options: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T & { error?: string; code?: string } }> {
  const token = await getFreshAuthToken();
  if (!token) {
    throw new Error('Sign in with your email and password first.');
  }

  const candidates = getApiCandidateUrls(apiPath);
  let lastRes: Response | null = null;
  let lastNetworkError = 'Unable to reach the backend server.';

  for (const endpoint of candidates) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 10000);
    try {
      const headers: Record<string, string> = {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers ? (options.headers as Record<string, string>) : {}),
        Authorization: `Bearer ${token}`,
      };

      const res = await fetch(endpoint, {
        ...options,
        headers,
        signal: controller.signal,
      });
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        lastRes = res;
        continue;
      }

      const data = (await res.json()) as T & { error?: string; code?: string };
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      if (err instanceof Error && err.message) {
        lastNetworkError = err.message;
      }
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  if (lastRes) {
    throw new Error(`Server returned HTTP ${lastRes.status}.`);
  }
  throw new Error(lastNetworkError);
}
