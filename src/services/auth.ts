import {
  User as FirebaseUser,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
} from '../firebase';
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

export interface AllowedEmailEntry {
  email: string;
  label: string;
  addedBy: string;
  addedAt: string;
  isAdmin?: boolean;
}

export interface AllowedEmailsResponse {
  adminEmail: string;
  updatedAt: string;
  entries: AllowedEmailEntry[];
}

interface BackendApprovalResult {
  approved: boolean;
  reason?: string;
}

const ADMIN_EMAIL = 'aspalacios.ttc@gmail.com';

const profileSyncPromises = new Map<string, Promise<void>>();
const approvalCheckPromises = new Map<string, Promise<BackendApprovalResult>>();
let lastAuthRejectionNotice = '';

export function getAuthRejectionNotice(): string {
  return lastAuthRejectionNotice;
}

export function clearAuthRejectionNotice(): void {
  lastAuthRejectionNotice = '';
}

export function mapFirebaseUserToAuthUser(user: FirebaseUser): AuthUser {
  const email = (user.email || '').trim();
  const lowerEmail = email.toLowerCase();
  const fallbackName = email ? email.split('@')[0] : 'IT Operator';
  const displayName = (user.displayName || fallbackName).trim().slice(0, 80);
  const isAdmin = lowerEmail === ADMIN_EMAIL && Boolean(user.emailVerified);
  return {
    uid: user.uid,
    email,
    username: fallbackName.toLowerCase().replace(/[^a-z0-9_-]/g, '') || user.uid.slice(0, 12),
    displayName,
    photoURL: (user.photoURL || '').trim().slice(0, 500),
    role: isAdmin ? 'IT Lead' : 'IT Operator',
  };
}

export async function verifyEmailApprovedWithBackend(
  user: FirebaseUser
): Promise<BackendApprovalResult> {
  const existing = approvalCheckPromises.get(user.uid);
  if (existing) {
    return existing;
  }

  const checkTask = (async (): Promise<BackendApprovalResult> => {
    let token = '';
    try {
      token = await user.getIdToken();
    } catch {
      return {
        approved: false,
        reason: 'Unable to read your session token. Please sign in again.',
      };
    }

    const candidates = getApiCandidateUrls('/api/auth/check');
    for (const endpoint of candidates) {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
          signal: controller.signal,
        });
        const ct = res.headers.get('content-type') || '';
        const data = ct.includes('application/json')
          ? ((await res.json()) as { approved?: boolean; error?: string })
          : null;

        if (res.ok && data?.approved === true) {
          lastAuthRejectionNotice = '';
          return { approved: true };
        }
        if (res.status === 403) {
          const reason =
            data?.error ||
            `Access denied: ${user.email || 'this account'} is not on the approved login list. Contact the IT administrator (${ADMIN_EMAIL}).`;
          lastAuthRejectionNotice = reason;
          return { approved: false, reason };
        }
        if (res.status === 401) {
          const reason = 'Session verification failed. Please sign in again.';
          lastAuthRejectionNotice = reason;
          return { approved: false, reason };
        }
      } catch {
        // try next candidate endpoint
      } finally {
        window.clearTimeout(timeoutId);
      }
    }

    const fallbackMsg =
      'Unable to verify login approval with the backend server. Please ensure the server is reachable and try again.';
    lastAuthRejectionNotice = fallbackMsg;
    return { approved: false, reason: fallbackMsg };
  })();

  approvalCheckPromises.set(user.uid, checkTask);
  try {
    return await checkTask;
  } finally {
    approvalCheckPromises.delete(user.uid);
  }
}

export async function ensureUserProfile(user: FirebaseUser): Promise<void> {
  const existingPromise = profileSyncPromises.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const syncTask = (async () => {
    const profilePath = `users/${user.uid}`;
    const ref = doc(db, 'users', user.uid);
    const email = (user.email || `${user.uid}@local.invalid`).trim().slice(0, 160);
    const displayName = (user.displayName || email.split('@')[0] || 'IT Operator')
      .trim()
      .slice(0, 80);
    const photoURL = (user.photoURL || '').trim().slice(0, 500);
    const operatorName = displayName.slice(0, 60);
    const lastLoginAt = new Date().toISOString();

    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, profilePath);
    }

    if (exists) {
      try {
        await updateDoc(ref, {
          email,
          displayName,
          photoURL,
          operatorName,
          lastLoginAt,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, profilePath);
      }
    } else {
      try {
        await setDoc(ref, {
          uid: user.uid,
          email,
          displayName,
          photoURL,
          operatorName,
          lastLoginAt,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, profilePath);
      }
    }
  })();

  profileSyncPromises.set(user.uid, syncTask);
  try {
    await syncTask;
  } catch (err) {
    profileSyncPromises.delete(user.uid);
    throw err;
  }
}

export async function signInWithGoogle(): Promise<AuthUser> {
  clearAuthRejectionNotice();
  const credential = await signInWithPopup(auth, googleProvider);
  if (!credential.user) {
    throw new Error('Google sign-in did not return an authenticated user.');
  }

  const approval = await verifyEmailApprovedWithBackend(credential.user);
  if (!approval.approved) {
    profileSyncPromises.clear();
    await signOut(auth).catch(() => undefined);
    throw new Error(
      approval.reason ||
        `Access denied: ${credential.user.email || 'this account'} is not approved to log in.`
    );
  }

  await ensureUserProfile(credential.user);
  return mapFirebaseUserToAuthUser(credential.user);
}

export async function signOutOperator(preserveNotice = false): Promise<void> {
  profileSyncPromises.clear();
  if (!preserveNotice) {
    clearAuthRejectionNotice();
  }
  await signOut(auth);
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export function getAuthUser(): AuthUser | null {
  return auth.currentUser ? mapFirebaseUserToAuthUser(auth.currentUser) : null;
}

export function subscribeAuthState(
  onChange: (user: AuthUser | null, ready: boolean, rejectionReason?: string) => void
): () => void {
  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      onChange(null, true, lastAuthRejectionNotice || undefined);
      return;
    }

    const approval = await verifyEmailApprovedWithBackend(fbUser);
    if (!approval.approved) {
      profileSyncPromises.clear();
      await signOut(auth).catch(() => undefined);
      onChange(null, true, approval.reason || lastAuthRejectionNotice || undefined);
      return;
    }

    try {
      await ensureUserProfile(fbUser);
      onChange(mapFirebaseUserToAuthUser(fbUser), true);
    } catch {
      onChange(mapFirebaseUserToAuthUser(fbUser), true);
    }
  });
}

async function requestAdminAllowlist<T>(
  apiPath: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await getFirebaseIdToken();
  if (!token) {
    throw new Error('You must be signed in as the IT Administrator.');
  }

  const candidates = getApiCandidateUrls(apiPath);
  let lastError = 'Unable to reach the approved-emails backend.';

  for (const endpoint of candidates) {
    try {
      const res = await fetch(endpoint, {
        ...options,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      });
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        continue;
      }
      const data = (await res.json()) as T & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status}).`);
      }
      return data;
    } catch (err) {
      if (err instanceof Error && err.message) {
        lastError = err.message;
        if (!/failed to fetch|networkerror|abort/i.test(err.message)) {
          throw err;
        }
      }
    }
  }

  throw new Error(lastError);
}

export async function fetchAllowedEmails(): Promise<AllowedEmailsResponse> {
  return requestAdminAllowlist<AllowedEmailsResponse>('/api/admin/allowed-emails', {
    method: 'GET',
  });
}

export async function addAllowedEmail(
  email: string,
  label = ''
): Promise<AllowedEmailsResponse> {
  return requestAdminAllowlist<AllowedEmailsResponse>('/api/admin/allowed-emails', {
    method: 'POST',
    body: JSON.stringify({ email, label }),
  });
}

export async function removeAllowedEmail(email: string): Promise<AllowedEmailsResponse> {
  return requestAdminAllowlist<AllowedEmailsResponse>(
    `/api/admin/allowed-emails?email=${encodeURIComponent(email)}`,
    {
      method: 'DELETE',
    }
  );
}
