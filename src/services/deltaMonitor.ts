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
import { authedApiFetch, getAuthToken } from './auth';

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

/** Loads recent delta alerts from backend storage on mount. */
export async function fetchRecentDeltas(limit = 100): Promise<CmmsDelta[]> {
  if (!getAuthToken()) return [];
  try {
    const res = await authedApiFetch<{ deltas?: CmmsDelta[] }>(
      '/api/monitor/state',
      { method: 'GET' }
    );
    if (!res.ok || !Array.isArray(res.data.deltas)) return [];
    return res.data.deltas
      .filter((d) => Boolean(d?.id && d?.summary))
      .sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime())
      .slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}

/** Loads current monitor_state watermark and sync status from backend storage. */
export async function fetchMonitorState(): Promise<MonitorState | null> {
  if (!getAuthToken()) return null;
  try {
    const res = await authedApiFetch<{ monitorState?: MonitorState }>(
      '/api/monitor/state',
      { method: 'GET' }
    );
    if (!res.ok || !res.data.monitorState) return null;
    return res.data.monitorState;
  } catch {
    return null;
  }
}

export async function saveDeltasToServer(deltas: CmmsDelta[]): Promise<void> {
  if (!getAuthToken() || deltas.length === 0) return;
  await authedApiFetch('/api/monitor/deltas/upsert', {
    method: 'POST',
    body: JSON.stringify({ deltas: deltas.slice(0, 200) }),
  });
}

export async function saveMonitorStateToServer(state: MonitorState): Promise<void> {
  if (!getAuthToken()) return;
  await authedApiFetch('/api/monitor/deltas/upsert', {
    method: 'POST',
    body: JSON.stringify({ monitorState: state }),
  });
}

export function subscribeCmmsDeltas(_handlers: {
  onInsert: (delta: CmmsDelta) => void;
  onUpdate: (delta: CmmsDelta) => void;
}): () => void {
  return () => undefined;
}

export function subscribeMonitorState(
  _onUpdate: (state: MonitorState) => void
): () => void {
  return () => undefined;
}

export async function updateDeltaStatus(
  id: string,
  status: DeltaStatus,
  _operatorName: string
): Promise<CmmsDelta | null> {
  if (!getAuthToken()) {
    throw new Error('Sign in with your email and password to update alert status.');
  }
  const res = await authedApiFetch<{ delta?: CmmsDelta | null }>(
    `/api/monitor/deltas/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }
  );
  if (!res.ok) {
    throw new Error(res.data.error || `Failed to update alert status (${res.status}).`);
  }
  return res.data.delta || null;
}

export async function acknowledgeManyDeltas(
  ids: string[],
  status: DeltaStatus,
  _operatorName: string
): Promise<void> {
  if (ids.length === 0) return;
  if (!getAuthToken()) {
    throw new Error('Sign in with your email and password to update alert statuses.');
  }
  const res = await authedApiFetch('/api/monitor/deltas/bulk-status', {
    method: 'POST',
    body: JSON.stringify({ ids: ids.slice(0, 400), status }),
  });
  if (!res.ok) {
    throw new Error(res.data.error || `Failed to update alert statuses (${res.status}).`);
  }
}

export async function triggerMonitorSync(context?: {
  cmmsSnapshot?: CmmsDatabase;
  itNotes?: ItNote[];
  monitorState?: MonitorState | null;
}): Promise<MonitorSyncResponse & { deltas?: CmmsDelta[]; monitorState?: MonitorState }> {
  if (!getAuthToken()) {
    throw new Error('Sign in with your email and password to run Delta Monitor sync.');
  }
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
  if (!res.ok) {
    throw new Error(res.data.error || `Delta sync failed (${res.status}).`);
  }
  return res.data;
}
