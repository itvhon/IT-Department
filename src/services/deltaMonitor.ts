import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  CmmsDatabase,
  CmmsDelta,
  DeltaStatus,
  ItNote,
  MonitorState,
  MonitorStationSnapshot,
  MonitorSyncResponse,
  StationLiveStatus,
} from '../types/cmms';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import { getApiCandidateUrls } from './apiOrigin';
import { ensureUserProfile, getFirebaseIdToken } from './auth';

export interface MonitorStationDefinition {
  id: string;
  name: string;
  role: string;
  sourceTables: string[];
}

export const MONITOR_STATIONS: MonitorStationDefinition[] = [
  {
    id: 'assets-fleet',
    name: 'Asset & Fleet Agent',
    role: 'Hardware Registry & CMMS Snapshot',
    sourceTables: ['assets', 'cmms_state'],
  },
  {
    id: 'preventive-maint',
    name: 'Preventive Maint. Agent',
    role: 'Quarterly PM & Condition Audits',
    sourceTables: ['maintenance_tasks'],
  },
  {
    id: 'helpdesk-triage',
    name: 'Helpdesk Triage Agent',
    role: 'Branch Tickets & SLA Escalations',
    sourceTables: ['helpdesk_tickets'],
  },
  {
    id: 'parts-disposal',
    name: 'Parts & Disposal Agent',
    role: 'Urgent Spares & Asset Turnovers',
    sourceTables: ['spare_parts', 'disposal_items'],
  },
  {
    id: 'wifi-portal',
    name: 'Wi-Fi Portal Agent',
    role: 'Ruijie Voucher Check-Ins',
    sourceTables: ['wifi_voucher_submissions'],
  },
  {
    id: 'comms-handover',
    name: 'Comms & Handover Agent',
    role: 'Team Chat & Shared IT Notes',
    sourceTables: ['team_chat_messages', 'it_notes'],
  },
];

const MONITOR_STATE_DOC_ID = 'cmms_default';

function sanitizeId(raw: string, prefix = 'delta'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `${prefix}-${Date.now().toString(36)}`;
}

async function fetchAuthedJson<T>(
  apiPath: string,
  init: RequestInit
): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> {
  const token = await getFirebaseIdToken();
  if (!token) {
    throw new Error('Sign in with Google to run Delta Monitor sync.');
  }

  const candidates = getApiCandidateUrls(apiPath);
  let lastRes: Response | null = null;
  for (const endpoint of candidates) {
    try {
      const attempt = await fetch(endpoint, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(init.headers || {}),
        },
      });
      const ct = attempt.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = (await attempt.json()) as T & { error?: string };
        return { ok: attempt.ok, status: attempt.status, data };
      }
      lastRes = attempt;
    } catch {
      // try next endpoint candidate
    }
  }

  throw new Error(
    lastRes
      ? `Delta Monitor server returned HTTP ${lastRes.status}.`
      : 'Delta Monitor server is unreachable.'
  );
}

export function buildStationSnapshots(
  deltas: CmmsDelta[],
  monitorState: MonitorState | null
): MonitorStationSnapshot[] {
  return MONITOR_STATIONS.map((station) => {
    const tableSet = new Set(station.sourceTables);
    const matching = deltas
      .filter((d) => tableSet.has(d.sourceTable))
      .sort(
        (a, b) =>
          new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime()
      );

    const unacknowledged = matching.filter((d) => d.status === 'unacknowledged');
    const criticalOrWarningCount = unacknowledged.filter(
      (d) => d.severity === 'critical' || d.severity === 'warning'
    ).length;
    const resolvedCount = matching.filter((d) => d.status === 'resolved').length;
    const latestDelta = matching[0] || null;

    let status: StationLiveStatus = 'Idle';
    if (criticalOrWarningCount > 0 || unacknowledged.length >= 3) {
      status = 'Needs Triage';
    } else if (unacknowledged.length > 0) {
      status = 'New Deltas';
    }

    return {
      id: station.id,
      name: station.name,
      role: station.role,
      sourceTables: station.sourceTables,
      status,
      unacknowledgedCount: unacknowledged.length,
      criticalOrWarningCount,
      resolvedCount,
      totalCount: matching.length,
      latestDelta,
      lastActivityAt: latestDelta?.detectedAt || monitorState?.lastCheckedAt || null,
    };
  });
}

export function mergeCmmsDeltaLists(
  existing: CmmsDelta[],
  incoming: CmmsDelta[]
): CmmsDelta[] {
  const byId = new Map<string, CmmsDelta>();
  for (const item of existing) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (item?.id) byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime()
  );
}

function mapDeltaDoc(docId: string, d: Record<string, unknown>): CmmsDelta {
  return {
    id: String(d.id || docId),
    sourceKey: String(d.sourceKey || ''),
    sourceTable: String(d.sourceTable || ''),
    sourceId: String(d.sourceId || ''),
    category: String(d.category || 'Operations'),
    severity: (d.severity || 'info') as CmmsDelta['severity'],
    title: String(d.title || ''),
    summary: String(d.summary || ''),
    status: (d.status || 'unacknowledged') as DeltaStatus,
    acknowledgedBy: d.acknowledgedBy ? String(d.acknowledgedBy) : undefined,
    acknowledgedAt: d.acknowledgedAt ? String(d.acknowledgedAt) : undefined,
    detectedAt: String(d.detectedAt || new Date().toISOString()),
    updatedAt: String(d.detectedAt || new Date().toISOString()),
  };
}

/** Loads recent delta alerts from Firestore on mount. */
export async function fetchRecentDeltas(limit = 100): Promise<CmmsDelta[]> {
  const fbUser = auth.currentUser;
  if (!fbUser) return [];
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/deltas`;

  try {
    const snap = await getDocs(
      query(collection(db, 'users', fbUser.uid, 'deltas'), where('ownerId', '==', fbUser.uid))
    );
    const items: CmmsDelta[] = [];
    snap.forEach((docSnap) => {
      const mapped = mapDeltaDoc(docSnap.id, docSnap.data());
      if (mapped.id && mapped.summary) {
        items.push(mapped);
      }
    });
    return items
      .sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime())
      .slice(0, Math.max(1, limit));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/** Loads current monitor_state watermark and sync status from Firestore. */
export async function fetchMonitorState(): Promise<MonitorState | null> {
  const fbUser = auth.currentUser;
  if (!fbUser) return null;
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/monitorState/${MONITOR_STATE_DOC_ID}`;

  try {
    const snap = await getDoc(doc(db, 'users', fbUser.uid, 'monitorState', MONITOR_STATE_DOC_ID));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: String(d.id || snap.id),
      lastCheckedAt: String(d.lastCheckedAt || new Date().toISOString()),
      lastSyncStatus: (d.lastSyncStatus || 'ok') as MonitorState['lastSyncStatus'],
      lastDeltaCount: typeof d.lastDeltaCount === 'number' ? d.lastDeltaCount : 0,
      lastError: d.lastError ? String(d.lastError) : undefined,
      updatedAt: String(d.lastCheckedAt || new Date().toISOString()),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveDeltasToFirestore(deltas: CmmsDelta[]): Promise<void> {
  const fbUser = auth.currentUser;
  if (!fbUser || deltas.length === 0) return;
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/deltas`;

  const existingIds = new Set<string>();
  try {
    const snap = await getDocs(
      query(collection(db, 'users', fbUser.uid, 'deltas'), where('ownerId', '==', fbUser.uid))
    );
    snap.forEach((d) => existingIds.add(d.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }

  const batch = writeBatch(db);
  for (const delta of deltas.slice(0, 100)) {
    const safeId = sanitizeId(delta.id, 'delta');
    const ref = doc(db, 'users', fbUser.uid, 'deltas', safeId);
    if (existingIds.has(safeId)) {
      batch.update(ref, {
        category: (delta.category || 'Operations').slice(0, 80),
        severity: delta.severity || 'info',
        title: (delta.title || 'Update').slice(0, 200),
        summary: (delta.summary || 'Updated record').slice(0, 2000),
        detectedAt: (delta.detectedAt || new Date().toISOString()).slice(0, 40),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(ref, {
        id: safeId,
        ownerId: fbUser.uid,
        sourceKey: (delta.sourceKey || safeId).slice(0, 200),
        sourceTable: (delta.sourceTable || 'cmms_state').slice(0, 64),
        sourceId: (delta.sourceId || safeId).slice(0, 128),
        category: (delta.category || 'Operations').slice(0, 80),
        severity: delta.severity || 'info',
        title: (delta.title || 'Update').slice(0, 200),
        summary: (delta.summary || 'Updated record').slice(0, 2000),
        status: delta.status || 'unacknowledged',
        acknowledgedBy: (delta.acknowledgedBy || '').slice(0, 80),
        acknowledgedAt: (delta.acknowledgedAt || '').slice(0, 40),
        detectedAt: (delta.detectedAt || new Date().toISOString()).slice(0, 40),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveMonitorStateToFirestore(state: MonitorState): Promise<void> {
  const fbUser = auth.currentUser;
  if (!fbUser) return;
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/monitorState/${MONITOR_STATE_DOC_ID}`;
  const ref = doc(db, 'users', fbUser.uid, 'monitorState', MONITOR_STATE_DOC_ID);

  let exists = false;
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const fields = {
    lastCheckedAt: (state.lastCheckedAt || new Date().toISOString()).slice(0, 40),
    lastSyncStatus: state.lastSyncStatus || 'ok',
    lastDeltaCount: Math.max(0, Math.min(10000, Math.round(state.lastDeltaCount || 0))),
    lastError: (state.lastError || '').slice(0, 600),
    updatedAt: serverTimestamp(),
  };

  try {
    if (exists) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, {
        id: MONITOR_STATE_DOC_ID,
        ownerId: fbUser.uid,
        ...fields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(
      err,
      exists ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }
}

/** Subscribes to live delta updates via Firestore onSnapshot. */
export function subscribeCmmsDeltas(handlers: {
  onInsert: (delta: CmmsDelta) => void;
  onUpdate: (delta: CmmsDelta) => void;
}): () => void {
  const fbUser = auth.currentUser;
  if (!fbUser) return () => undefined;
  const path = `users/${fbUser.uid}/deltas`;

  const q = query(
    collection(db, 'users', fbUser.uid, 'deltas'),
    where('ownerId', '==', fbUser.uid)
  );
  let initial = true;

  return onSnapshot(
    q,
    (snapshot) => {
      if (initial) {
        initial = false;
        return;
      }
      snapshot.docChanges().forEach((change) => {
        const mapped = mapDeltaDoc(change.doc.id, change.doc.data());
        if (change.type === 'added') {
          handlers.onInsert(mapped);
        } else if (change.type === 'modified') {
          handlers.onUpdate(mapped);
        }
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

/** Subscribes to live monitor watermark updates via Firestore onSnapshot. */
export function subscribeMonitorState(
  onUpdate: (state: MonitorState) => void
): () => void {
  const fbUser = auth.currentUser;
  if (!fbUser) return () => undefined;
  const path = `users/${fbUser.uid}/monitorState/${MONITOR_STATE_DOC_ID}`;

  return onSnapshot(
    doc(db, 'users', fbUser.uid, 'monitorState', MONITOR_STATE_DOC_ID),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      onUpdate({
        id: String(d.id || snap.id),
        lastCheckedAt: String(d.lastCheckedAt || new Date().toISOString()),
        lastSyncStatus: (d.lastSyncStatus || 'ok') as MonitorState['lastSyncStatus'],
        lastDeltaCount: typeof d.lastDeltaCount === 'number' ? d.lastDeltaCount : 0,
        lastError: d.lastError ? String(d.lastError) : undefined,
        updatedAt: String(d.lastCheckedAt || new Date().toISOString()),
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export async function updateDeltaStatus(
  id: string,
  status: DeltaStatus,
  operatorName: string
): Promise<CmmsDelta | null> {
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Sign in with Google to update alert status.');
  }
  await ensureUserProfile(fbUser);
  const safeId = sanitizeId(id, 'delta');
  const path = `users/${fbUser.uid}/deltas/${safeId}`;
  const ref = doc(db, 'users', fbUser.uid, 'deltas', safeId);
  const nowIso = new Date().toISOString();

  try {
    await updateDoc(ref, {
      status,
      acknowledgedBy: operatorName.slice(0, 80),
      acknowledgedAt: nowIso.slice(0, 40),
      updatedAt: serverTimestamp(),
    });
    const updatedSnap = await getDoc(ref);
    if (!updatedSnap.exists()) return null;
    return mapDeltaDoc(updatedSnap.id, updatedSnap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function acknowledgeManyDeltas(
  ids: string[],
  status: DeltaStatus,
  operatorName: string
): Promise<void> {
  if (ids.length === 0) return;
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Sign in with Google to update alert statuses.');
  }
  await ensureUserProfile(fbUser);
  const path = `users/${fbUser.uid}/deltas`;
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  for (const id of ids.slice(0, 400)) {
    const safeId = sanitizeId(id, 'delta');
    const ref = doc(db, 'users', fbUser.uid, 'deltas', safeId);
    batch.update(ref, {
      status,
      acknowledgedBy: operatorName.slice(0, 80),
      acknowledgedAt: nowIso.slice(0, 40),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function triggerMonitorSync(context?: {
  cmmsSnapshot?: CmmsDatabase;
  itNotes?: ItNote[];
  monitorState?: MonitorState | null;
}): Promise<MonitorSyncResponse & { deltas?: CmmsDelta[]; monitorState?: MonitorState }> {
  const res = await fetchAuthedJson<
    MonitorSyncResponse & { deltas?: CmmsDelta[]; monitorState?: MonitorState }
  >('/api/monitor/sync', {
    method: 'POST',
    body: JSON.stringify({
      cmmsSnapshot: context?.cmmsSnapshot,
      itNotes: context?.itNotes,
      monitorState: context?.monitorState,
    }),
  });
  if (!res.ok) {
    throw new Error(res.data.error || `Delta sync failed (${res.status}).`);
  }

  if (Array.isArray(res.data.deltas) && res.data.deltas.length > 0) {
    await saveDeltasToFirestore(res.data.deltas);
  }
  if (res.data.monitorState) {
    await saveMonitorStateToFirestore(res.data.monitorState);
  }

  return res.data;
}
