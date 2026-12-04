import {
  collection,
  deleteDoc,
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
  ChatChannel,
  CmmsDelta,
  ItNote,
  MonitorState,
  NoteCategory,
  OnlinePresenceUser,
  TeamChatMessage,
  WifiVoucherSubmission,
} from '../types/cmms';
import { ensureUserProfileReady, getAuthUser } from './auth';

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

const VALID_CHANNELS = new Set<ChatChannel>([
  'general-it',
  'branch-support',
  'maintenance-ops',
  'parts-procurement',
]);

const VALID_NOTE_CATEGORIES = new Set<NoteCategory>([
  'Handover',
  'Runbook',
  'Incident',
  'Maintenance',
  'Config',
]);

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

class TeamFirestoreClient {
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private currentPresence: OnlinePresenceUser | null = null;
  private connected = false;
  private unsubMessages: (() => void) | null = null;
  private unsubNotes: (() => void) | null = null;
  private cachedMessages: TeamChatMessage[] = [];
  private cachedNotes: ItNote[] = [];

  connect(presence: OnlinePresenceUser): void {
    this.disconnect();
    const bound = this.bindPresenceToAccount(presence);
    this.currentPresence = bound;
    this.emitEvent({
      type: 'presence:update',
      onlineUsers: [bound],
    });

    const uid = auth.currentUser?.uid;
    if (!uid) {
      this.setConnected(false);
      const fallback = loadLocalTeamCache();
      this.emitEvent({
        type: 'team:init',
        messages: fallback.messages,
        notes: fallback.notes,
        onlineUsers: [bound],
      });
      return;
    }

    void ensureUserProfileReady().then(() => {
      if (this.currentPresence !== bound) return;
      this.attachFirestoreListeners(uid, bound);
    });
  }

  private attachFirestoreListeners(uid: string, bound: OnlinePresenceUser): void {
    const fallback = loadLocalTeamCache();
    this.cachedMessages = fallback.messages;
    this.cachedNotes = fallback.notes;

    const msgPath = `users/${uid}/teamMessages`;
    const msgQuery = query(
      collection(db, 'users', uid, 'teamMessages'),
      where('ownerId', '==', uid)
    );
    this.unsubMessages = onSnapshot(
      msgQuery,
      (snapshot) => {
        const docs: TeamChatMessage[] = [];
        snapshot.forEach((docSnap) => {
          const d = docSnap.data() as {
            id?: string;
            channel?: ChatChannel;
            sender?: string;
            senderRole?: string;
            content?: string;
            assetCode?: string;
            branchLocation?: string;
            clientCreatedAt?: string;
          };
          if (!d?.content) return;
          docs.push({
            id: d.id || docSnap.id,
            channel: VALID_CHANNELS.has(d.channel as ChatChannel)
              ? (d.channel as ChatChannel)
              : 'general-it',
            sender: d.sender || 'IT Operator',
            senderRole: d.senderRole || 'IT Operator',
            content: d.content,
            assetCode: d.assetCode || undefined,
            branchLocation: d.branchLocation || undefined,
            createdAt: d.clientCreatedAt || new Date().toISOString(),
          });
        });

        this.cachedMessages =
          docs.length > 0
            ? docs.sort(
                (a, b) =>
                  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
              )
            : fallback.messages;

        saveLocalTeamCache({
          messages: this.cachedMessages,
          notes: this.cachedNotes,
        });
        this.setConnected(true);
        this.emitEvent({
          type: 'team:init',
          messages: this.cachedMessages,
          notes: this.cachedNotes,
          onlineUsers: [bound],
        });
      },
      (err) => {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.LIST, msgPath);
        }
      }
    );

    const notePath = `users/${uid}/itNotes`;
    const noteQuery = query(
      collection(db, 'users', uid, 'itNotes'),
      where('ownerId', '==', uid)
    );
    this.unsubNotes = onSnapshot(
      noteQuery,
      (snapshot) => {
        const docs: ItNote[] = [];
        snapshot.forEach((docSnap) => {
          const d = docSnap.data() as {
            id?: string;
            title?: string;
            content?: string;
            category?: NoteCategory;
            branchLocation?: string;
            assetCode?: string;
            author?: string;
            pinned?: boolean;
            clientCreatedAt?: string;
            clientUpdatedAt?: string;
          };
          if (!d?.title) return;
          docs.push({
            id: d.id || docSnap.id,
            title: d.title,
            content: d.content || '',
            category: VALID_NOTE_CATEGORIES.has(d.category as NoteCategory)
              ? (d.category as NoteCategory)
              : 'Handover',
            branchLocation: d.branchLocation || '',
            assetCode: d.assetCode || undefined,
            author: d.author || 'IT Operator',
            pinned: Boolean(d.pinned),
            createdAt: d.clientCreatedAt || new Date().toISOString(),
            updatedAt: d.clientUpdatedAt || new Date().toISOString(),
          });
        });

        this.cachedNotes =
          docs.length > 0
            ? docs.sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
                return (
                  new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
                );
              })
            : fallback.notes;

        saveLocalTeamCache({
          messages: this.cachedMessages,
          notes: this.cachedNotes,
        });
        this.setConnected(true);
        this.emitEvent({
          type: 'team:init',
          messages: this.cachedMessages,
          notes: this.cachedNotes,
          onlineUsers: [bound],
        });
      },
      (err) => {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.LIST, notePath);
        }
      }
    );
  }

  async loadInitialState(): Promise<LocalCollabCache> {
    const uid = await ensureUserProfileReady();
    if (!uid) {
      const fallback = loadLocalTeamCache();
      this.emitEvent({
        type: 'team:init',
        messages: fallback.messages,
        notes: fallback.notes,
      });
      return fallback;
    }

    try {
      const [msgSnap, noteSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'users', uid, 'teamMessages'),
            where('ownerId', '==', uid)
          )
        ),
        getDocs(
          query(collection(db, 'users', uid, 'itNotes'), where('ownerId', '==', uid))
        ),
      ]);
      const fallback = loadLocalTeamCache();
      const messages = msgSnap.empty
        ? fallback.messages
        : msgSnap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: String(data.id || d.id),
              channel: VALID_CHANNELS.has(data.channel as ChatChannel)
                ? (data.channel as ChatChannel)
                : 'general-it',
              sender: String(data.sender || 'IT Operator'),
              senderRole: String(data.senderRole || 'IT Operator'),
              content: String(data.content || ''),
              assetCode: data.assetCode ? String(data.assetCode) : undefined,
              branchLocation: data.branchLocation
                ? String(data.branchLocation)
                : undefined,
              createdAt: String(data.clientCreatedAt || new Date().toISOString()),
            };
          });
      const notes = noteSnap.empty
        ? fallback.notes
        : noteSnap.docs.map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: String(data.id || d.id),
              title: String(data.title || ''),
              content: String(data.content || ''),
              category: VALID_NOTE_CATEGORIES.has(data.category as NoteCategory)
                ? (data.category as NoteCategory)
                : 'Handover',
              branchLocation: data.branchLocation
                ? String(data.branchLocation)
                : '',
              assetCode: data.assetCode ? String(data.assetCode) : undefined,
              author: String(data.author || 'IT Operator'),
              pinned: Boolean(data.pinned),
              createdAt: String(data.clientCreatedAt || new Date().toISOString()),
              updatedAt: String(data.clientUpdatedAt || new Date().toISOString()),
            };
          });
      return { messages, notes };
    } catch {
      return loadLocalTeamCache();
    }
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
    const sender = (
      session?.displayName ||
      this.currentPresence?.userName ||
      message.sender ||
      'IT Operator'
    ).slice(0, 80);
    const senderRole = (
      session?.role ||
      this.currentPresence?.role ||
      message.senderRole ||
      'IT Operator'
    ).slice(0, 60);
    const safeId = sanitizeDocId(message.id, 'msg');
    const createdAtIso = (message.createdAt || new Date().toISOString()).slice(0, 40);
    const channel: ChatChannel = VALID_CHANNELS.has(message.channel)
      ? message.channel
      : 'general-it';

    const boundMessage: TeamChatMessage = {
      ...message,
      id: safeId,
      channel,
      sender,
      senderRole,
      content: message.content.trim().slice(0, 4000),
      assetCode: message.assetCode ? message.assetCode.trim().slice(0, 64) : undefined,
      branchLocation: message.branchLocation
        ? message.branchLocation.trim().slice(0, 64)
        : undefined,
      createdAt: createdAtIso,
    };

    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      messages: mergeChatMessage(cache.messages, boundMessage),
    });
    this.emitEvent({ type: 'chat:created', message: boundMessage });

    if (!boundMessage.content) return;
    void ensureUserProfileReady().then(async (uid) => {
      if (!uid) return;
      const path = `users/${uid}/teamMessages/${safeId}`;
      try {
        await setDoc(doc(db, 'users', uid, 'teamMessages', safeId), {
          id: safeId,
          ownerId: uid,
          channel,
          sender: boundMessage.sender || 'IT Operator',
          senderRole: boundMessage.senderRole || 'IT Operator',
          content: boundMessage.content,
          assetCode: boundMessage.assetCode || '',
          branchLocation: boundMessage.branchLocation || '',
          clientCreatedAt: createdAtIso,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.CREATE, path);
        }
      }
    });
  }

  deleteChatMessage(id: string): void {
    const safeId = sanitizeDocId(id, 'msg');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      messages: cache.messages.filter((m) => m.id !== id && m.id !== safeId),
    });
    this.emitEvent({ type: 'chat:deleted', id: safeId });

    void ensureUserProfileReady().then(async (uid) => {
      if (!uid) return;
      const path = `users/${uid}/teamMessages/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'teamMessages', safeId));
      } catch (err) {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.DELETE, path);
        }
      }
    });
  }

  upsertNote(note: ItNote): void {
    const safeId = sanitizeDocId(note.id, 'note');
    const nowIso = new Date().toISOString();
    const category: NoteCategory = VALID_NOTE_CATEGORIES.has(note.category)
      ? note.category
      : 'Handover';

    const cleanedNote: ItNote = {
      ...note,
      id: safeId,
      category,
      title: (note.title || 'Untitled Note').trim().slice(0, 160),
      content: (note.content || ' ').trim().slice(0, 8000) || ' ',
      branchLocation: (note.branchLocation || '').trim().slice(0, 64),
      assetCode: (note.assetCode || '').trim().slice(0, 64),
      author: (note.author || getAuthUser()?.displayName || 'IT Operator')
        .trim()
        .slice(0, 80),
      pinned: Boolean(note.pinned),
      createdAt: (note.createdAt || nowIso).slice(0, 40),
      updatedAt: (note.updatedAt || nowIso).slice(0, 40),
    };

    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      notes: mergeItNote(cache.notes, cleanedNote),
    });
    this.emitEvent({ type: 'note:upserted', note: cleanedNote });

    void ensureUserProfileReady().then(async (uid) => {
      if (!uid) return;
      const path = `users/${uid}/itNotes/${safeId}`;
      const noteRef = doc(db, 'users', uid, 'itNotes', safeId);
      try {
        const existingSnap = await getDoc(noteRef);
        if (existingSnap.exists()) {
          await updateDoc(noteRef, {
            title: cleanedNote.title,
            content: cleanedNote.content,
            category: cleanedNote.category,
            branchLocation: cleanedNote.branchLocation || '',
            assetCode: cleanedNote.assetCode || '',
            author: cleanedNote.author || 'IT Operator',
            pinned: cleanedNote.pinned,
            clientUpdatedAt: cleanedNote.updatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(noteRef, {
            id: safeId,
            ownerId: uid,
            title: cleanedNote.title,
            content: cleanedNote.content,
            category: cleanedNote.category,
            branchLocation: cleanedNote.branchLocation || '',
            assetCode: cleanedNote.assetCode || '',
            author: cleanedNote.author || 'IT Operator',
            pinned: cleanedNote.pinned,
            clientCreatedAt: cleanedNote.createdAt,
            clientUpdatedAt: cleanedNote.updatedAt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.WRITE, path);
        }
      }
    });
  }

  deleteNote(id: string): void {
    const safeId = sanitizeDocId(id, 'note');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      notes: cache.notes.filter((n) => n.id !== id && n.id !== safeId),
    });
    this.emitEvent({ type: 'note:deleted', id: safeId });

    void ensureUserProfileReady().then(async (uid) => {
      if (!uid) return;
      const path = `users/${uid}/itNotes/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'itNotes', safeId));
      } catch (err) {
        if (!isOfflineError(err)) {
          handleFirestoreError(err, OperationType.DELETE, path);
        }
      }
    });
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
    if (this.unsubMessages) {
      this.unsubMessages();
      this.unsubMessages = null;
    }
    if (this.unsubNotes) {
      this.unsubNotes();
      this.unsubNotes = null;
    }
    this.setConnected(false);
  }
}

export const teamSocket = new TeamFirestoreClient();
