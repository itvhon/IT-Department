import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../firebase';
import { ensureUserProfileReady } from './auth';

export interface WorkspacePreferences {
  theme: 'light' | 'dark';
  officeLayout: Record<string, { x: number; z: number }>;
}

const PREF_DOC_ID = 'workspace';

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
  const uid = await ensureUserProfileReady();
  if (!uid) return null;
  const path = `users/${uid}/preferences/${PREF_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'preferences', PREF_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as {
      theme?: string;
      officeLayout?: Record<string, { x: number; z: number }>;
    };
    const theme =
      data.theme === 'dark' ? 'dark' : data.theme === 'light' ? 'light' : undefined;
    const officeLayout =
      data.officeLayout && typeof data.officeLayout === 'object'
        ? sanitizeOfficeLayout(data.officeLayout)
        : undefined;
    return { theme, officeLayout };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('offline') || msg.includes('network')) {
      return null;
    }
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveWorkspacePreferences(
  prefs: Partial<WorkspacePreferences>
): Promise<void> {
  const uid = await ensureUserProfileReady();
  if (!uid) return;
  const path = `users/${uid}/preferences/${PREF_DOC_ID}`;
  const prefRef = doc(db, 'users', uid, 'preferences', PREF_DOC_ID);

  try {
    const existingSnap = await getDoc(prefRef);
    const existingData = existingSnap.exists()
      ? (existingSnap.data() as {
          theme?: 'light' | 'dark';
          officeLayout?: Record<string, { x: number; z: number }>;
        })
      : null;

    const nextTheme =
      prefs.theme === 'dark' || prefs.theme === 'light'
        ? prefs.theme
        : existingData?.theme === 'dark'
        ? 'dark'
        : 'light';

    const nextLayout =
      prefs.officeLayout !== undefined
        ? sanitizeOfficeLayout(prefs.officeLayout)
        : sanitizeOfficeLayout(existingData?.officeLayout || {});

    if (existingSnap.exists()) {
      await updateDoc(prefRef, {
        theme: nextTheme,
        officeLayout: nextLayout,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(prefRef, {
        id: PREF_DOC_ID,
        ownerId: uid,
        theme: nextTheme,
        officeLayout: nextLayout,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    const msg =
      err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('offline') || msg.includes('network')) {
      return;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
