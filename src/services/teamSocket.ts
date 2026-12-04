import type {
  CmmsDelta,
  ItNote,
  MonitorState,
  OnlinePresenceUser,
  TeamChatMessage,
  WifiVoucherSubmission,
} from '../types/cmms';
import { authedApiFetch, getAuthToken, getAuthUser } from './auth';

export type TeamSocketEvent =
  | {
      type: 'team:init';
      messages: TeamChatMessage[];
      notes: ItNote[];
      onlineUsers?: OnlinePresenceUser[];
    }
  | { type: 'presence:update'; onlineUsers: OnlinePresenceUser[] }
  | { type: 'chat:created'; message: TeamChatMessage }
  | { type: 'chat:deleted'; id: string }
  | { type: 'note:upserted'; note: ItNote }
  | { type: 'note:deleted'; id: string }
  | { type: 'cmms:updated'; updatedAt?: string; senderId?: string }
  | { type: 'deltas:updated'; deltas?: CmmsDelta[]; monitorState?: MonitorState }
  | { type: 'monitor:updated'; monitorState: MonitorState }
  | { type: 'voucher:created'; submission: WifiVoucherSubmission }
  | { type: 'voucher:deleted'; id: string };

export function mergeChatMessage(
  prev: TeamChatMessage[],
  incoming: TeamChatMessage
): TeamChatMessage[] {
  const next = prev.some((m) => m.id === incoming.id)
    ? prev.map((m) => (m.id === incoming.id ? incoming : m))
    : [...prev, incoming];
  return next
    .slice()
    .sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    )
    .slice(-400);
}

export function mergeItNote(prev: ItNote[], incoming: ItNote): ItNote[] {
  const next = prev.some((n) => n.id === incoming.id)
    ? prev.map((n) => (n.id === incoming.id ? incoming : n))
    : [incoming, ...prev];
  return next.slice().sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
}

const CLIENT_ID_KEY = 'tristellar_team_client_id';
const LOCAL_COLLAB_KEY = 'tristellar_team_collab_cache_v1';

interface LocalCollabCache {
  messages: TeamChatMessage[];
  notes: ItNote[];
}

export const SEED_FALLBACK_CACHE: LocalCollabCache = {
  messages: [
    {
      id: 'msg-seed-001',
      channel: 'general-it',
      sender: 'Mac',
      senderRole: 'IT Lead',
      content:
        'Morning team — Q4 BIS Main Tanza Server backup restore drill passed. Remember to log actual dates in Preventive Maint. once branch PM sheets are signed.',
      assetCode: '00510-01',
      branchLocation: 'Main',
      createdAt: '2026-11-15T08:15:00.000Z',
    },
    {
      id: 'msg-seed-002',
      channel: 'branch-support',
      sender: 'Francis',
      senderRole: 'IT Support',
      content:
        'Heading to Conchu Dispatch Bay 1 for HP M404dn fuser bushing inspection. AnyDesk relay on Conchu server is verified online.',
      assetCode: '00542-01',
      branchLocation: 'Conchu',
      createdAt: '2026-11-15T08:42:00.000Z',
    },
    {
      id: 'msg-seed-003',
      channel: 'maintenance-ops',
      sender: 'Vhon',
      senderRole: 'IT Support',
      content:
        'Conchu Core PoE Switch 24-Port cleaned and verified at 58W load. Camera D4 PoE boot reseated, monitoring packet loss.',
      assetCode: '00519-04',
      branchLocation: 'Conchu',
      createdAt: '2026-11-15T09:10:00.000Z',
    },
    {
      id: 'msg-seed-004',
      channel: 'parts-procurement',
      sender: 'Mac',
      senderRole: 'IT Lead',
      content:
        'Follow up with Jack on urgent 500GB NVMe SSDs and 12V 9Ah UPS batteries — Bacoor NVR UPS already retired.',
      assetCode: '00604-05',
      branchLocation: 'Bacoor',
      createdAt: '2026-11-15T09:28:00.000Z',
    },
  ],
  notes: [
    {
      id: 'note-seed-001',
      title: 'Q4 Shift Handover — Conchu & Amaya Priority Items',
      content:
        '1. Conchu Dispatch Laser Printer (00542-01): Fuser bushing noise reported during heavy waybill printing.\n2. Amaya Sales MFC-L3750CDW (00571-02): Marked DOWN awaiting DR263CL drum kit.\n3. Conchu CCTV D4 (192.168.110.14): Monitor PoE stability after RJ45 boot replacement.',
      category: 'Handover',
      branchLocation: 'Conchu',
      assetCode: '00542-01',
      author: 'Mac',
      pinned: true,
      createdAt: '2026-11-15T08:05:00.000Z',
      updatedAt: '2026-11-15T08:05:00.000Z',
    },
    {
      id: 'note-seed-002',
      title: 'BIS Main Tanza Server — AnyDesk & SQL Maintenance Runbook',
      content:
        'AnyDesk ID: 412889501. Before rebooting ML350 Gen10, confirm Accounting & Dispatch users are logged out of BIS ERP, check APC Smart-UPS 3000 battery capacity (>90%), and verify RAID-10 status in HPE Smart Storage Administrator.',
      category: 'Runbook',
      branchLocation: 'Main',
      assetCode: '00510-01',
      author: 'Mac',
      pinned: true,
      createdAt: '2026-11-14T16:20:00.000Z',
      updatedAt: '2026-11-14T16:20:00.000Z',
    },
    {
      id: 'note-seed-003',
      title: 'Bacoor NVR Rack UPS Battery Replacement Spec',
      content:
        'Decommissioned APC Back-UPS Pro 1500VA (00604-05) requires 2x 12V 9Ah SLA batteries (F2 terminals) for spare refurbishment. Coordinate turnover pickup with Main Warehouse.',
      category: 'Incident',
      branchLocation: 'Bacoor',
      assetCode: '00604-05',
      author: 'Vhon',
      pinned: false,
      createdAt: '2026-11-13T11:45:00.000Z',
      updatedAt: '2026-11-13T11:45:00.000Z',
    },
    {
      id: 'note-seed-004',
      title: 'Conchu CCTV Subnet Reservation Map',
      content:
        'Conchu NVR cameras use static 192.168.110.11 - 192.168.110.20 outside DHCP pool (.50-.200). PoE ports 1-8 on UniFi Switch 24 PoE (00519-04) are labeled D1-D8.',
      category: 'Config',
      branchLocation: 'Conchu',
      assetCode: '00519-04',
      author: 'Francis',
      pinned: false,
      createdAt: '2026-11-12T14:00:00.000Z',
      updatedAt: '2026-11-12T14:00:00.000Z',
    },
  ],
};

function sanitizeDocId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `${prefix}-${Date.now().toString(36)}`;
}

export function loadLocalTeamCache(): LocalCollabCache {
  try {
    const raw = window.localStorage.getItem(LOCAL_COLLAB_KEY);
    if (!raw) return structuredClone(SEED_FALLBACK_CACHE);
    const parsed = JSON.parse(raw) as Partial<LocalCollabCache>;
    return {
      messages: Array.isArray(parsed.messages)
        ? parsed.messages
        : structuredClone(SEED_FALLBACK_CACHE.messages),
      notes: Array.isArray(parsed.notes)
        ? parsed.notes
        : structuredClone(SEED_FALLBACK_CACHE.notes),
    };
  } catch {
    return structuredClone(SEED_FALLBACK_CACHE);
  }
}

export function saveLocalTeamCache(cache: LocalCollabCache): void {
  try {
    window.localStorage.setItem(LOCAL_COLLAB_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

export function getOrCreateClientId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing) return existing;
    const created = `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return `op-${Date.now().toString(36)}`;
  }
}

type EventListener = (event: TeamSocketEvent) => void;
type StatusListener = (connected: boolean) => void;

class TeamApiRealtimeClient {
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private currentPresence: OnlinePresenceUser | null = null;
  private connected = false;
  private pollTimer: number | null = null;

  connect(presence: OnlinePresenceUser): void {
    const bound = this.bindPresenceToAccount(presence);
    this.currentPresence = bound;
    this.emitEvent({
      type: 'presence:update',
      onlineUsers: [bound],
    });

    if (!getAuthToken()) {
      this.setConnected(false);
      return;
    }

    void this.syncFromServer(bound);
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
    }
    this.pollTimer = window.setInterval(() => {
      if (getAuthToken() && this.currentPresence) {
        void this.syncFromServer(this.currentPresence);
      }
    }, 30000);
  }

  private async syncFromServer(boundPresence: OnlinePresenceUser): Promise<LocalCollabCache> {
    try {
      const res = await authedApiFetch<{
        messages?: TeamChatMessage[];
        notes?: ItNote[];
      }>('/api/team/state', { method: 'GET' });
      if (res.ok) {
        const messages = Array.isArray(res.data.messages) ? res.data.messages : [];
        const notes = Array.isArray(res.data.notes) ? res.data.notes : [];
        const result = { messages, notes };
        saveLocalTeamCache(result);
        this.setConnected(true);
        this.emitEvent({
          type: 'team:init',
          messages,
          notes,
          onlineUsers: [boundPresence],
        });
        return result;
      }
    } catch {
      // fall back to local cache
    }

    this.setConnected(false);
    const fallback = loadLocalTeamCache();
    this.emitEvent({
      type: 'team:init',
      messages: fallback.messages,
      notes: fallback.notes,
      onlineUsers: [boundPresence],
    });
    return fallback;
  }

  async loadInitialState(): Promise<LocalCollabCache> {
    if (getAuthToken() && this.currentPresence) {
      return this.syncFromServer(this.currentPresence);
    }
    const fallback = loadLocalTeamCache();
    this.emitEvent({
      type: 'team:init',
      messages: fallback.messages,
      notes: fallback.notes,
    });
    return fallback;
  }

  private bindPresenceToAccount(
    presence: OnlinePresenceUser
  ): OnlinePresenceUser {
    const session = getAuthUser();
    if (!session) return presence;
    return {
      ...presence,
      userName: session.displayName,
      role: session.role,
    };
  }

  private emitEvent(event: TeamSocketEvent): void {
    this.eventListeners.forEach((cb) => cb(event));
  }

  private setConnected(val: boolean): void {
    if (this.connected === val) return;
    this.connected = val;
    this.statusListeners.forEach((cb) => cb(val));
  }

  announcePresence(presence: OnlinePresenceUser): void {
    const bound = this.bindPresenceToAccount(presence);
    this.currentPresence = bound;
    this.emitEvent({
      type: 'presence:update',
      onlineUsers: [bound],
    });
  }

  sendChatMessage(message: TeamChatMessage): void {
    const session = getAuthUser();
    const sender =
      (session?.displayName || this.currentPresence?.userName || message.sender || 'IT Operator').slice(0, 80);
    const senderRole =
      (session?.role || this.currentPresence?.role || message.senderRole || 'IT Operator').slice(0, 60);
    const safeId = sanitizeDocId(message.id, 'msg');
    const boundMessage: TeamChatMessage = {
      ...message,
      id: safeId,
      sender,
      senderRole,
      content: message.content.trim().slice(0, 4000),
      assetCode: message.assetCode ? message.assetCode.trim().slice(0, 64) : undefined,
      branchLocation: message.branchLocation ? message.branchLocation.trim().slice(0, 64) : undefined,
    };

    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      messages: mergeChatMessage(cache.messages, boundMessage),
    });
    this.emitEvent({ type: 'chat:created', message: boundMessage });

    if (!getAuthToken() || !boundMessage.content) return;
    void authedApiFetch('/api/team/messages', {
      method: 'POST',
      body: JSON.stringify(boundMessage),
    }).catch(() => undefined);
  }

  deleteChatMessage(id: string): void {
    const safeId = sanitizeDocId(id, 'msg');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      messages: cache.messages.filter((m) => m.id !== id && m.id !== safeId),
    });
    this.emitEvent({ type: 'chat:deleted', id: safeId });

    if (!getAuthToken()) return;
    void authedApiFetch(`/api/team/messages/${encodeURIComponent(safeId)}`, {
      method: 'DELETE',
    }).catch(() => undefined);
  }

  upsertNote(note: ItNote): void {
    const safeId = sanitizeDocId(note.id, 'note');
    const nowIso = new Date().toISOString();
    const cleanedNote: ItNote = {
      ...note,
      id: safeId,
      title: (note.title || 'Untitled Note').trim().slice(0, 160),
      content: (note.content || ' ').trim().slice(0, 8000) || ' ',
      branchLocation: (note.branchLocation || '').trim().slice(0, 64),
      assetCode: (note.assetCode || '').trim().slice(0, 64),
      author: (note.author || getAuthUser()?.displayName || 'IT Operator').trim().slice(0, 80),
      createdAt: (note.createdAt || nowIso).slice(0, 40),
      updatedAt: (note.updatedAt || nowIso).slice(0, 40),
    };

    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      notes: mergeItNote(cache.notes, cleanedNote),
    });
    this.emitEvent({ type: 'note:upserted', note: cleanedNote });

    if (!getAuthToken()) return;
    void authedApiFetch('/api/team/notes', {
      method: 'PUT',
      body: JSON.stringify(cleanedNote),
    }).catch(() => undefined);
  }

  deleteNote(id: string): void {
    const safeId = sanitizeDocId(id, 'note');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      notes: cache.notes.filter((n) => n.id !== id && n.id !== safeId),
    });
    this.emitEvent({ type: 'note:deleted', id: safeId });

    if (!getAuthToken()) return;
    void authedApiFetch(`/api/team/notes/${encodeURIComponent(safeId)}`, {
      method: 'DELETE',
    }).catch(() => undefined);
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.connected);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  disconnect(): void {
    this.currentPresence = null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.setConnected(false);
  }
}

export const teamSocket = new TeamApiRealtimeClient();
