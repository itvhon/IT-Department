import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import { ensureUserProfile } from './auth';

const PREF_DOC_ID = 'workspace';

export interface WorkspacePreferences {
  theme: 'light' | 'dark';
  officeLayout: Record<string, { x: number; z: number }>;
}

function sanitizeOfficeLayout(
  raw: Record<string, { x: number; z: number }>
): Record<string, { x: number; z: number }> {
  const result: Record<string, { x: number; z: number }> = {};
  for (const [key, val] of Object.entries(raw).slice(0, 40)) {
    if (
      val &&
      typeof val.x === 'number' &&
      Number.isFinite(val.x) &&
      typeof val.z === 'number' &&
      Number.isFinite(val.z)
    ) {
      result[key.slice(0, 64)] = { x: val.x, z: val.z };
    }
  }
  return result;
}

export async function loadWorkspacePreferences(): Promise<Partial<WorkspacePreferences> | null> {
  const fbUser = auth.currentUser;
  if (!fbUser) return null;
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/preferences/${PREF_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', fbUser.uid, 'preferences', PREF_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data();
    const theme = data.theme === 'dark' ? 'dark' : data.theme === 'light' ? 'light' : undefined;
    const officeLayout =
      data.officeLayout && typeof data.officeLayout === 'object'
        ? sanitizeOfficeLayout(data.officeLayout as Record<string, { x: number; z: number }>)
        : undefined;
    return { theme, officeLayout };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveWorkspacePreferences(
  prefs: Partial<WorkspacePreferences>
): Promise<void> {
  const fbUser = auth.currentUser;
  if (!fbUser) return;
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/preferences/${PREF_DOC_ID}`;
  const ref = doc(db, 'users', fbUser.uid, 'preferences', PREF_DOC_ID);

  let existing: Record<string, unknown> | null = null;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      existing = snap.data();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const nextTheme: 'light' | 'dark' =
    prefs.theme === 'dark' || prefs.theme === 'light'
      ? prefs.theme
      : existing?.theme === 'dark'
      ? 'dark'
      : 'light';

  const nextLayout =
    prefs.officeLayout !== undefined
      ? sanitizeOfficeLayout(prefs.officeLayout)
      : existing?.officeLayout && typeof existing.officeLayout === 'object'
      ? sanitizeOfficeLayout(existing.officeLayout as Record<string, { x: number; z: number }>)
      : {};

  try {
    if (existing) {
      await updateDoc(ref, {
        theme: nextTheme,
        officeLayout: nextLayout,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id: PREF_DOC_ID,
        ownerId: fbUser.uid,
        theme: nextTheme,
        officeLayout: nextLayout,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(
      err,
      existing ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}
