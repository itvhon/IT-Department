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
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import type {
  CmmsDatabase,
  CmmsDelta,
  DeltaSeverity,
  DeltaStatus,
  ItNote,
  MonitorState,
  MonitorStationSnapshot,
  MonitorSyncResponse,
  StationLiveStatus,
} from '../types/cmms';
import { authedApiFetch, ensureUserProfileReady } from './auth';

export interface MonitorStationDefinition {
  id: string;
  name: string;
  role: string;
  sourceTables: string[];
}

const MONITOR_STATE_ID = 'cmms_default';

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

function sanitizeDocId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `${prefix}-${Date.now().toString(36)}`;
}

function isOfflineError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network')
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

function mapDeltaDoc(id: string, data: Record<string, unknown>): CmmsDelta | null {
  if (!data?.summary) return null;
  const sevRaw = String(data.severity || 'info');
  const severity: DeltaSeverity =
    sevRaw === 'critical' || sevRaw === 'warning' ? sevRaw : 'info';
  const stRaw = String(data.status || 'unacknowledged');
  const status: DeltaStatus =
    stRaw === 'acknowledged' || stRaw === 'resolved' ? stRaw : 'unacknowledged';
  return {
    id: String(data.id || id),
    sourceKey: String(data.sourceKey || id),
    sourceTable: String(data.sourceTable || 'cmms_state'),
    sourceId: String(data.sourceId || id),
    category: String(data.category || 'Operations'),
    severity,
    title: String(data.title || 'CMMS Alert'),
    summary: String(data.summary || ''),
    status,
    acknowledgedBy: data.acknowledgedBy ? String(data.acknowledgedBy) : undefined,
    acknowledgedAt: data.acknowledgedAt ? String(data.acknowledgedAt) : undefined,
    detectedAt: String(data.detectedAt || new Date().toISOString()),
    updatedAt: String(data.detectedAt || new Date().toISOString()),
  };
}

/** Loads recent delta alerts from Firestore on mount. */
export async function fetchRecentDeltas(limit = 100): Promise<CmmsDelta[]> {
  const uid = await ensureUserProfileReady();
  if (!uid) return [];
  const path = `users/${uid}/deltas`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'deltas'), where('ownerId', '==', uid))
    );
    const items: CmmsDelta[] = [];
    snap.forEach((docSnap) => {
      const mapped = mapDeltaDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (mapped) items.push(mapped);
    });
    return items
      .sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime())
      .slice(0, Math.max(1, limit));
  } catch (err) {
    if (!isOfflineError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
    return [];
  }
}

/** Loads current monitor_state watermark and sync status from Firestore. */
export async function fetchMonitorState(): Promise<MonitorState | null> {
  const uid = await ensureUserProfileReady();
  if (!uid) return null;
  const path = `users/${uid}/monitorState/${MONITOR_STATE_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'monitorState', MONITOR_STATE_ID));
    if (!snap.exists()) return null;
    const d = snap.data() as Record<string, unknown>;
    const syncStatusRaw = String(d.lastSyncStatus || 'ok');
    const lastSyncStatus =
      syncStatusRaw === 'no_deltas' || syncStatusRaw === 'error'
        ? syncStatusRaw
        : 'ok';
    return {
      id: String(d.id || MONITOR_STATE_ID),
      lastCheckedAt: String(d.lastCheckedAt || new Date().toISOString()),
      lastSyncStatus,
      lastDeltaCount: Number(d.lastDeltaCount ?? 0),
      lastError: d.lastError ? String(d.lastError) : undefined,
      updatedAt: String(d.lastCheckedAt || new Date().toISOString()),
    };
  } catch (err) {
    if (!isOfflineError(err)) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    return null;
  }
}

export async function saveDeltasToServer(deltas: CmmsDelta[]): Promise<void> {
  const uid = await ensureUserProfileReady();
  if (!uid || deltas.length === 0) return;

  for (const delta of deltas.slice(0, 100)) {
    const safeId = sanitizeDocId(delta.id || delta.sourceKey, 'delta');
    const path = `users/${uid}/deltas/${safeId}`;
    const ref = doc(db, 'users', uid, 'deltas', safeId);
    const severity: DeltaSeverity =
      delta.severity === 'critical' || delta.severity === 'warning'
        ? delta.severity
        : 'info';
    const status: DeltaStatus =
      delta.status === 'acknowledged' || delta.status === 'resolved'
        ? delta.status
        : 'unacknowledged';

    try {
      const existing = await getDoc(ref);
      if (existing.exists()) {
        const prevData = existing.data() as { status?: string };
        if (prevData?.status === 'resolved') continue;
        await updateDoc(ref, {
          category: (delta.category || 'Operations').slice(0, 80),
          severity,
          title: (delta.title || 'CMMS Alert').slice(0, 200),
          summary: (delta.summary || 'Status updated.').slice(0, 2000),
          detectedAt: (delta.detectedAt || new Date().toISOString()).slice(0, 40),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          id: safeId,
          ownerId: uid,
          sourceKey: (delta.sourceKey || safeId).slice(0, 200),
          sourceTable: (delta.sourceTable || 'cmms_state').slice(0, 64),
          sourceId: (delta.sourceId || safeId).slice(0, 128),
          category: (delta.category || 'Operations').slice(0, 80),
          severity,
          title: (delta.title || 'CMMS Alert').slice(0, 200),
          summary: (delta.summary || 'Status updated.').slice(0, 2000),
          status,
          acknowledgedBy: (delta.acknowledgedBy || '').slice(0, 80),
          acknowledgedAt: (delta.acknowledgedAt || '').slice(0, 40),
          detectedAt: (delta.detectedAt || new Date().toISOString()).slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      if (!isOfflineError(err)) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  }
}

export async function saveMonitorStateToServer(state: MonitorState): Promise<void> {
  const uid = await ensureUserProfileReady();
  if (!uid) return;
  const path = `users/${uid}/monitorState/${MONITOR_STATE_ID}`;
  const ref = doc(db, 'users', uid, 'monitorState', MONITOR_STATE_ID);
  const lastSyncStatus =
    state.lastSyncStatus === 'no_deltas' || state.lastSyncStatus === 'error'
      ? state.lastSyncStatus
      : 'ok';
  const lastDeltaCount = Math.min(
    10000,
    Math.max(0, Math.round(Number(state.lastDeltaCount) || 0))
  );
  const lastCheckedAt = (state.lastCheckedAt || new Date().toISOString()).slice(0, 40);
  const lastError = (state.lastError || '').slice(0, 600);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        lastCheckedAt,
        lastSyncStatus,
        lastDeltaCount,
        lastError,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id: MONITOR_STATE_ID,
        ownerId: uid,
        lastCheckedAt,
        lastSyncStatus,
        lastDeltaCount,
        lastError,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    if (!isOfflineError(err)) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }
}

export function subscribeCmmsDeltas(handlers: {
  onInsert: (delta: CmmsDelta) => void;
  onUpdate: (delta: CmmsDelta) => void;
}): () => void {
  const uid = auth.currentUser?.uid;
  if (!uid) return () => undefined;

  const path = `users/${uid}/deltas`;
  const q = query(collection(db, 'users', uid, 'deltas'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.metadata.hasPendingWrites) return;
      snapshot.docChanges().forEach((change) => {
        const mapped = mapDeltaDoc(
          change.doc.id,
          change.doc.data() as Record<string, unknown>
        );
        if (!mapped) return;
        if (change.type === 'added') {
          handlers.onInsert(mapped);
        } else if (change.type === 'modified') {
          handlers.onUpdate(mapped);
        }
      });
    },
    (err) => {
      if (!isOfflineError(err)) {
        handleFirestoreError(err, OperationType.LIST, path);
      }
    }
  );
}

export function subscribeMonitorState(
  onUpdate: (state: MonitorState) => void
): () => void {
  const uid = auth.currentUser?.uid;
  if (!uid) return () => undefined;

  const path = `users/${uid}/monitorState/${MONITOR_STATE_ID}`;
  return onSnapshot(
    doc(db, 'users', uid, 'monitorState', MONITOR_STATE_ID),
    (snap) => {
      if (snap.metadata.hasPendingWrites || !snap.exists()) return;
      const d = snap.data() as Record<string, unknown>;
      const syncStatusRaw = String(d.lastSyncStatus || 'ok');
      const lastSyncStatus =
        syncStatusRaw === 'no_deltas' || syncStatusRaw === 'error'
          ? syncStatusRaw
          : 'ok';
      onUpdate({
        id: String(d.id || MONITOR_STATE_ID),
        lastCheckedAt: String(d.lastCheckedAt || new Date().toISOString()),
        lastSyncStatus,
        lastDeltaCount: Number(d.lastDeltaCount ?? 0),
        lastError: d.lastError ? String(d.lastError) : undefined,
        updatedAt: String(d.lastCheckedAt || new Date().toISOString()),
      });
    },
    (err) => {
      if (!isOfflineError(err)) {
        handleFirestoreError(err, OperationType.GET, path);
      }
    }
  );
}

export async function updateDeltaStatus(
  id: string,
  status: DeltaStatus,
  operatorName: string
): Promise<CmmsDelta | null> {
  const uid = await ensureUserProfileReady();
  if (!uid) {
    throw new Error('Sign in with your email and password to update alert status.');
  }
  const safeId = sanitizeDocId(id, 'delta');
  const path = `users/${uid}/deltas/${safeId}`;
  const ref = doc(db, 'users', uid, 'deltas', safeId);
  const nowIso = new Date().toISOString().slice(0, 40);
  const acknowledgedBy =
    status === 'unacknowledged' ? '' : (operatorName || 'IT Operator').slice(0, 80);
  const acknowledgedAt = status === 'unacknowledged' ? '' : nowIso;

  try {
    await updateDoc(ref, {
      status,
      acknowledgedBy,
      acknowledgedAt,
      updatedAt: serverTimestamp(),
    });
    const updatedSnap = await getDoc(ref);
    if (!updatedSnap.exists()) return null;
    return mapDeltaDoc(
      updatedSnap.id,
      updatedSnap.data() as Record<string, unknown>
    );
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
  const uid = await ensureUserProfileReady();
  if (!uid) {
    throw new Error('Sign in with your email and password to update alert statuses.');
  }
  const nowIso = new Date().toISOString().slice(0, 40);
  const acknowledgedBy =
    status === 'unacknowledged' ? '' : (operatorName || 'IT Operator').slice(0, 80);
  const acknowledgedAt = status === 'unacknowledged' ? '' : nowIso;

  for (const id of ids.slice(0, 400)) {
    const safeId = sanitizeDocId(id, 'delta');
    const path = `users/${uid}/deltas/${safeId}`;
    try {
      await updateDoc(doc(db, 'users', uid, 'deltas', safeId), {
        status,
        acknowledgedBy,
        acknowledgedAt,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (!isOfflineError(err)) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  }
}

function runClientDeltaAudit(context?: {
  cmmsSnapshot?: CmmsDatabase;
  itNotes?: ItNote[];
}): { deltas: CmmsDelta[]; monitorState: MonitorState } {
  const nowIso = new Date().toISOString();
  const snap = context?.cmmsSnapshot;
  const generated: CmmsDelta[] = [];

  if (snap) {
    const downAssets = (snap.assets || []).filter(
      (a) => a.operationalStatus === 'DOWN' || a.operationalStatus === 'DEGRADED'
    );
    if (downAssets.length > 0) {
      const hasDown = downAssets.some((a) => a.operationalStatus === 'DOWN');
      generated.push({
        id: 'delta-assets-health',
        sourceKey: `assets:${downAssets.length}:${downAssets.map((a) => a.assetCode).slice(0, 3).join(',')}`,
        sourceTable: 'cmms_state',
        sourceId: 'assets',
        category: 'Assets & Fleet',
        severity: hasDown ? 'critical' : 'warning',
        title: `${downAssets.length} Down/Degraded Asset(s) Tracked`,
        summary: downAssets
          .slice(0, 3)
          .map((a) => `${a.assetCode} (${a.equipmentName} · ${a.branchLocation})`)
          .join('; '),
        status: 'unacknowledged',
        detectedAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const pendingPm = (snap.maintenanceTasks || []).filter(
      (t) => t.status === 'Pending'
    );
    if (pendingPm.length > 0) {
      generated.push({
        id: 'delta-pm-pending',
        sourceKey: `pm:${pendingPm.length}`,
        sourceTable: 'maintenance_tasks',
        sourceId: 'pm',
        category: 'Preventive Maintenance',
        severity: pendingPm.length >= 10 ? 'warning' : 'info',
        title: `${pendingPm.length} Pending PM Work Order(s)`,
        summary: `Next scheduled PM work orders include ${pendingPm
          .slice(0, 3)
          .map((t) => `${t.seqNumber} (${t.branchLocation})`)
          .join(', ')}.`,
        status: 'unacknowledged',
        detectedAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const urgentParts = (snap.spareParts || []).filter(
      (p) => Boolean(p.isUrgent) || Number(p.stockLeft ?? 0) === 0
    );
    if (urgentParts.length > 0) {
      generated.push({
        id: 'delta-parts-urgent',
        sourceKey: `parts:${urgentParts.length}`,
        sourceTable: 'spare_parts',
        sourceId: 'parts',
        category: 'Parts & Disposal',
        severity: 'warning',
        title: `${urgentParts.length} Urgent / Out-of-Stock Spare Part(s)`,
        summary: urgentParts
          .slice(0, 3)
          .map((p) => `${p.item} (stock: ${p.stockLeft})`)
          .join('; '),
        status: 'unacknowledged',
        detectedAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const openTickets = (snap.helpdeskTickets || []).filter((t) => {
      const st = String(t.status || '').toLowerCase();
      return Boolean(st) && st !== 'done' && st !== 'resolved' && st !== 'closed';
    });
    if (openTickets.length > 0) {
      generated.push({
        id: 'delta-helpdesk-open',
        sourceKey: `tickets:${openTickets.length}`,
        sourceTable: 'helpdesk_tickets',
        sourceId: 'tickets',
        category: 'Helpdesk Triage',
        severity: openTickets.length >= 5 ? 'warning' : 'info',
        title: `${openTickets.length} Open Helpdesk Ticket(s)`,
        summary: openTickets
          .slice(0, 3)
          .map((t) => `${t.ticketNo}: ${String(t.description || '').slice(0, 60)}`)
          .join('; '),
        status: 'unacknowledged',
        detectedAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  return {
    deltas: generated,
    monitorState: {
      id: MONITOR_STATE_ID,
      lastCheckedAt: nowIso,
      lastSyncStatus: generated.length > 0 ? 'ok' : 'no_deltas',
      lastDeltaCount: generated.length,
      updatedAt: nowIso,
    },
  };
}

export async function triggerMonitorSync(context?: {
  cmmsSnapshot?: CmmsDatabase;
  itNotes?: ItNote[];
  monitorState?: MonitorState | null;
}): Promise<MonitorSyncResponse & { deltas?: CmmsDelta[]; monitorState?: MonitorState }> {
  if (!auth.currentUser) {
    throw new Error('Sign in with your email and password to run Delta Monitor sync.');
  }

  try {
    const res = await authedApiFetch<
      MonitorSyncResponse & { deltas?: CmmsDelta[]; monitorState?: MonitorState }
    >('/api/monitor/sync', {
      method: 'POST',
      body: JSON.stringify({
        cmmsSnapshot: context?.cmmsSnapshot,
        itNotes: context?.itNotes,
        monitorState: context?.monitorState,
      }),
    });
    if (res.ok) {
      if (Array.isArray(res.data.deltas) && res.data.deltas.length > 0) {
        await saveDeltasToServer(res.data.deltas).catch(() => undefined);
      }
      if (res.data.monitorState) {
        await saveMonitorStateToServer(res.data.monitorState).catch(() => undefined);
      }
      return res.data;
    }
  } catch {
    // On static hosts without backend server, execute local client-side CMMS audit + Firestore save
  }

  const localAudit = runClientDeltaAudit(context);
  await saveDeltasToServer(localAudit.deltas);
  await saveMonitorStateToServer(localAudit.monitorState);

  return {
    synced: true,
    skippedGemini: true,
    deltasFound: localAudit.deltas.length,
    upserted: localAudit.deltas.length,
    previousWatermark:
      context?.monitorState?.lastCheckedAt || localAudit.monitorState.lastCheckedAt,
    lastCheckedAt: localAudit.monitorState.lastCheckedAt,
    message:
      localAudit.deltas.length > 0
        ? `Synced ${localAudit.deltas.length} operational delta alert(s) to Firestore.`
        : 'All monitored CMMS stations are clear.',
    deltas: localAudit.deltas,
    monitorState: localAudit.monitorState,
  };
}
