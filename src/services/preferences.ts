import { authedApiFetch, getAuthToken } from './auth';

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
  if (!getAuthToken()) return null;
  try {
    const res = await authedApiFetch<{
      preferences?: {
        theme?: string;
        officeLayout?: Record<string, { x: number; z: number }>;
      } | null;
    }>('/api/preferences', { method: 'GET' });
    if (!res.ok || !res.data.preferences) return null;
    const data = res.data.preferences;
    const theme =
      data.theme === 'dark' ? 'dark' : data.theme === 'light' ? 'light' : undefined;
    const officeLayout =
      data.officeLayout && typeof data.officeLayout === 'object'
        ? sanitizeOfficeLayout(data.officeLayout)
        : undefined;
    return { theme, officeLayout };
  } catch {
    return null;
  }
}

export async function saveWorkspacePreferences(
  prefs: Partial<WorkspacePreferences>
): Promise<void> {
  if (!getAuthToken()) return;
  try {
    await authedApiFetch('/api/preferences', {
      method: 'PUT',
      body: JSON.stringify({
        ...(prefs.theme ? { theme: prefs.theme } : {}),
        ...(prefs.officeLayout !== undefined
          ? { officeLayout: sanitizeOfficeLayout(prefs.officeLayout) }
          : {}),
      }),
    });
  } catch {
    // ignore background preference persistence failures
  }
}
