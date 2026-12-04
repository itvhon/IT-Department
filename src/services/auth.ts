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
  hasPassword?: boolean;
}

export interface AllowedEmailsResponse {
  adminEmail: string;
  updatedAt: string;
  entries: AllowedEmailEntry[];
}

export interface AuthStatusResponse {
  adminEmail: string;
  needsAdminSetup: boolean;
}

const ADMIN_EMAIL = 'aspalacios.ttc@gmail.com';

// Session credentials are kept strictly in JS memory (never in localStorage or sessionStorage).
let inMemoryToken: string | null = null;
let inMemoryUser: AuthUser | null = null;
let lastAuthRejectionNotice = '';

type AuthListener = (
  user: AuthUser | null,
  ready: boolean,
  rejectionReason?: string
) => void;
const authListeners = new Set<AuthListener>();

function normalizeServerUser(raw: {
  uid?: string;
  email?: string;
  displayName?: string;
  role?: string;
}): AuthUser {
  const email = (raw.email || '').trim();
  const fallbackName = email ? email.split('@')[0] : 'IT Operator';
  const displayName = (raw.displayName || fallbackName).trim().slice(0, 80);
  const uid = (raw.uid || '').trim() || `op-${fallbackName}`;
  const isAdmin = email.toLowerCase() === ADMIN_EMAIL && raw.role === 'IT Lead';
  return {
    uid,
    email,
    username:
      fallbackName.toLowerCase().replace(/[^a-z0-9_-]/g, '') || uid.slice(0, 12),
    displayName,
    photoURL: '',
    role: isAdmin ? 'IT Lead' : 'IT Operator',
  };
}

function notifyAuthListeners(): void {
  const userSnapshot = inMemoryUser;
  const notice = lastAuthRejectionNotice || undefined;
  authListeners.forEach((listener) => {
    listener(userSnapshot, true, notice);
  });
}

function setSessionState(token: string | null, user: AuthUser | null): void {
  inMemoryToken = token;
  inMemoryUser = user;
  notifyAuthListeners();
}

export function getAuthRejectionNotice(): string {
  return lastAuthRejectionNotice;
}

export function clearAuthRejectionNotice(): void {
  lastAuthRejectionNotice = '';
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function getAuthUser(): AuthUser | null {
  return inMemoryUser;
}

export function subscribeAuthState(onChange: AuthListener): () => void {
  authListeners.add(onChange);
  onChange(inMemoryUser, true, lastAuthRejectionNotice || undefined);
  return () => {
    authListeners.delete(onChange);
  };
}

async function fetchJsonAcrossCandidates<T>(
  apiPath: string,
  options: RequestInit = {},
  requireAuth = false
): Promise<{ ok: boolean; status: number; data: T & { error?: string; code?: string } }> {
  const token = inMemoryToken;
  if (requireAuth && !token) {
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
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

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
      if (
        requireAuth &&
        (res.status === 401 ||
          (res.status === 403 && data?.code === 'EMAIL_NOT_APPROVED'))
      ) {
        lastAuthRejectionNotice =
          data?.error || 'Your operator session expired. Please sign in again.';
        setSessionState(null, null);
      }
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

export async function authedApiFetch<T>(
  apiPath: string,
  options: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T & { error?: string; code?: string } }> {
  return fetchJsonAcrossCandidates<T>(apiPath, options, true);
}

export async function getAuthStatus(): Promise<AuthStatusResponse> {
  const res = await fetchJsonAcrossCandidates<AuthStatusResponse>(
    '/api/auth/status',
    { method: 'GET' },
    false
  );
  if (!res.ok) {
    throw new Error(res.data.error || 'Unable to check server authentication status.');
  }
  return {
    adminEmail: res.data.adminEmail || ADMIN_EMAIL,
    needsAdminSetup: Boolean(res.data.needsAdminSetup),
  };
}

export async function setupAdminPassword(
  password: string,
  displayName = 'Primary IT Administrator'
): Promise<AuthUser> {
  clearAuthRejectionNotice();
  const res = await fetchJsonAcrossCandidates<{
    token?: string;
    user?: { uid?: string; email?: string; displayName?: string; role?: string };
  }>(
    '/api/auth/setup-admin',
    {
      method: 'POST',
      body: JSON.stringify({
        email: ADMIN_EMAIL,
        password,
        displayName,
      }),
    },
    false
  );

  if (!res.ok || !res.data.token || !res.data.user) {
    throw new Error(res.data.error || 'Failed to complete primary admin setup.');
  }

  const user = normalizeServerUser(res.data.user);
  setSessionState(res.data.token, user);
  return user;
}

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<AuthUser> {
  clearAuthRejectionNotice();
  const res = await fetchJsonAcrossCandidates<{
    token?: string;
    user?: { uid?: string; email?: string; displayName?: string; role?: string };
  }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    },
    false
  );

  if (!res.ok || !res.data.token || !res.data.user) {
    const err = new Error(
      res.data.error || 'Unable to sign in. Please verify your email and password.'
    ) as Error & { code?: string };
    err.code = res.data.code;
    throw err;
  }

  const user = normalizeServerUser(res.data.user);
  setSessionState(res.data.token, user);
  return user;
}

export async function registerApprovedAccount(
  email: string,
  password: string,
  displayName = ''
): Promise<AuthUser> {
  clearAuthRejectionNotice();
  const res = await fetchJsonAcrossCandidates<{
    token?: string;
    user?: { uid?: string; email?: string; displayName?: string; role?: string };
  }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        password,
        displayName: displayName.trim(),
      }),
    },
    false
  );

  if (!res.ok || !res.data.token || !res.data.user) {
    throw new Error(
      res.data.error || 'Unable to activate account. Ensure your email is approved.'
    );
  }

  const user = normalizeServerUser(res.data.user);
  setSessionState(res.data.token, user);
  return user;
}

export async function signOutOperator(preserveNotice = false): Promise<void> {
  if (!preserveNotice) {
    clearAuthRejectionNotice();
  }
  setSessionState(null, null);
}

export async function fetchAllowedEmails(): Promise<AllowedEmailsResponse> {
  const res = await authedApiFetch<AllowedEmailsResponse>(
    '/api/admin/allowed-emails',
    { method: 'GET' }
  );
  if (!res.ok) {
    throw new Error(res.data.error || `Failed to load approved accounts (${res.status}).`);
  }
  return res.data;
}

export async function addAllowedEmail(
  email: string,
  label = '',
  password = ''
): Promise<AllowedEmailsResponse> {
  const res = await authedApiFetch<AllowedEmailsResponse>(
    '/api/admin/allowed-emails',
    {
      method: 'POST',
      body: JSON.stringify({
        email,
        label,
        ...(password ? { password } : {}),
      }),
    }
  );
  if (!res.ok) {
    throw new Error(res.data.error || `Unable to approve email (${res.status}).`);
  }
  return res.data;
}

export async function setAllowedEmailPassword(
  email: string,
  password: string
): Promise<AllowedEmailsResponse> {
  const res = await authedApiFetch<AllowedEmailsResponse>(
    '/api/admin/set-password',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }
  );
  if (!res.ok) {
    throw new Error(res.data.error || `Unable to update password (${res.status}).`);
  }
  return res.data;
}

export async function removeAllowedEmail(email: string): Promise<AllowedEmailsResponse> {
  const res = await authedApiFetch<AllowedEmailsResponse>(
    `/api/admin/allowed-emails?email=${encodeURIComponent(email)}`,
    {
      method: 'DELETE',
    }
  );
  if (!res.ok) {
    throw new Error(res.data.error || `Unable to remove email (${res.status}).`);
  }
  return res.data;
}
