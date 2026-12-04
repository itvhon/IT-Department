import {
  collection,
  deleteDoc,
  doc,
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
  CmmsDelta,
  ItNote,
  MonitorState,
  OnlinePresenceUser,
  TeamChatMessage,
  WifiVoucherSubmission,
} from '../types/cmms';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import { ensureUserProfile, getAuthUser } from './auth';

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

class TeamFirestoreRealtimeClient {
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private currentPresence: OnlinePresenceUser | null = null;
  private connected = false;
  private unsubNotes: (() => void) | null = null;
  private unsubMessages: (() => void) | null = null;
  private knownNoteIds = new Set<string>();

  connect(presence: OnlinePresenceUser): void {
    const bound = this.bindPresenceToAccount(presence);
    this.currentPresence = bound;
    this.emitEvent({
      type: 'presence:update',
      onlineUsers: [bound],
    });

    const fbUser = auth.currentUser;
    if (!fbUser) {
      this.setConnected(false);
      return;
    }

    void this.initAndSubscribe(fbUser.uid, bound);
  }

  private async initAndSubscribe(
    uid: string,
    boundPresence: OnlinePresenceUser
  ): Promise<void> {
    this.teardownListeners();

    try {
      if (auth.currentUser) {
        await ensureUserProfile(auth.currentUser);
      }

      const initial = await this.loadInitialStateForUid(uid);
      this.emitEvent({
        type: 'team:init',
        messages: initial.messages,
        notes: initial.notes,
        onlineUsers: [boundPresence],
      });

      const notesPath = `users/${uid}/itNotes`;
      const messagesPath = `users/${uid}/teamMessages`;

      const notesQ = query(
        collection(db, 'users', uid, 'itNotes'),
        where('ownerId', '==', uid)
      );
      let firstNotesSnap = true;
      this.unsubNotes = onSnapshot(
        notesQ,
        (snapshot) => {
          this.setConnected(true);
          this.knownNoteIds.clear();
          const notesList: ItNote[] = [];
          snapshot.forEach((docSnap) => {
            this.knownNoteIds.add(docSnap.id);
            const d = docSnap.data();
            notesList.push({
              id: String(d.id || docSnap.id),
              title: String(d.title || ''),
              content: String(d.content || ''),
              category: (d.category || 'Handover') as ItNote['category'],
              branchLocation: String(d.branchLocation || ''),
              assetCode: String(d.assetCode || ''),
              author: String(d.author || 'IT Operator'),
              pinned: Boolean(d.pinned),
              createdAt: String(d.clientCreatedAt || new Date().toISOString()),
              updatedAt: String(d.clientUpdatedAt || new Date().toISOString()),
            });
          });

          if (firstNotesSnap) {
            firstNotesSnap = false;
            return;
          }

          const cache = loadLocalTeamCache();
          const sortedNotes = notesList.sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
          });
          saveLocalTeamCache({ ...cache, notes: sortedNotes });
          this.emitEvent({
            type: 'team:init',
            messages: cache.messages,
            notes: sortedNotes,
            onlineUsers: [boundPresence],
          });
        },
        (error) => {
          this.setConnected(false);
          handleFirestoreError(error, OperationType.GET, notesPath);
        }
      );

      const messagesQ = query(
        collection(db, 'users', uid, 'teamMessages'),
        where('ownerId', '==', uid)
      );
      let firstMessagesSnap = true;
      this.unsubMessages = onSnapshot(
        messagesQ,
        (snapshot) => {
          this.setConnected(true);
          const msgList: TeamChatMessage[] = [];
          snapshot.forEach((docSnap) => {
            const d = docSnap.data();
            msgList.push({
              id: String(d.id || docSnap.id),
              channel: (d.channel || 'general-it') as TeamChatMessage['channel'],
              sender: String(d.sender || 'IT Operator'),
              senderRole: String(d.senderRole || 'IT Operator'),
              content: String(d.content || ''),
              assetCode: d.assetCode ? String(d.assetCode) : undefined,
              branchLocation: d.branchLocation ? String(d.branchLocation) : undefined,
              createdAt: String(d.clientCreatedAt || new Date().toISOString()),
            });
          });

          if (firstMessagesSnap) {
            firstMessagesSnap = false;
            return;
          }

          const cache = loadLocalTeamCache();
          const sortedMsgs = msgList
            .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
            .slice(-400);
          saveLocalTeamCache({ ...cache, messages: sortedMsgs });
          this.emitEvent({
            type: 'team:init',
            messages: sortedMsgs,
            notes: cache.notes,
            onlineUsers: [boundPresence],
          });
        },
        (error) => {
          this.setConnected(false);
          handleFirestoreError(error, OperationType.GET, messagesPath);
        }
      );

      this.setConnected(true);
    } catch {
      this.setConnected(false);
    }
  }

  private async loadInitialStateForUid(uid: string): Promise<LocalCollabCache> {
    const notesPath = `users/${uid}/itNotes`;
    const messagesPath = `users/${uid}/teamMessages`;

    let notes: ItNote[] = [];
    let messages: TeamChatMessage[] = [];

    try {
      const notesSnap = await getDocs(
        query(collection(db, 'users', uid, 'itNotes'), where('ownerId', '==', uid))
      );
      this.knownNoteIds.clear();
      notesSnap.forEach((docSnap) => {
        this.knownNoteIds.add(docSnap.id);
        const d = docSnap.data();
        notes.push({
          id: String(d.id || docSnap.id),
          title: String(d.title || ''),
          content: String(d.content || ''),
          category: (d.category || 'Handover') as ItNote['category'],
          branchLocation: String(d.branchLocation || ''),
          assetCode: String(d.assetCode || ''),
          author: String(d.author || 'IT Operator'),
          pinned: Boolean(d.pinned),
          createdAt: String(d.clientCreatedAt || new Date().toISOString()),
          updatedAt: String(d.clientUpdatedAt || new Date().toISOString()),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, notesPath);
    }

    try {
      const msgSnap = await getDocs(
        query(collection(db, 'users', uid, 'teamMessages'), where('ownerId', '==', uid))
      );
      msgSnap.forEach((docSnap) => {
        const d = docSnap.data();
        messages.push({
          id: String(d.id || docSnap.id),
          channel: (d.channel || 'general-it') as TeamChatMessage['channel'],
          sender: String(d.sender || 'IT Operator'),
          senderRole: String(d.senderRole || 'IT Operator'),
          content: String(d.content || ''),
          assetCode: d.assetCode ? String(d.assetCode) : undefined,
          branchLocation: d.branchLocation ? String(d.branchLocation) : undefined,
          createdAt: String(d.clientCreatedAt || new Date().toISOString()),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, messagesPath);
    }

    if (notes.length === 0 && messages.length === 0) {
      const seed = structuredClone(SEED_FALLBACK_CACHE);
      const batch = writeBatch(db);
      for (const note of seed.notes) {
        const safeId = sanitizeDocId(note.id, 'note');
        this.knownNoteIds.add(safeId);
        batch.set(doc(db, 'users', uid, 'itNotes', safeId), {
          id: safeId,
          ownerId: uid,
          title: note.title.slice(0, 160),
          content: note.content.slice(0, 8000),
          category: note.category,
          branchLocation: (note.branchLocation || '').slice(0, 64),
          assetCode: (note.assetCode || '').slice(0, 64),
          author: note.author.slice(0, 80),
          pinned: Boolean(note.pinned),
          clientCreatedAt: note.createdAt.slice(0, 40),
          clientUpdatedAt: note.updatedAt.slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      for (const msg of seed.messages) {
        const safeId = sanitizeDocId(msg.id, 'msg');
        batch.set(doc(db, 'users', uid, 'teamMessages', safeId), {
          id: safeId,
          ownerId: uid,
          channel: msg.channel,
          sender: msg.sender.slice(0, 80),
          senderRole: (msg.senderRole || 'IT Operator').slice(0, 60),
          content: msg.content.slice(0, 4000),
          assetCode: (msg.assetCode || '').slice(0, 64),
          branchLocation: (msg.branchLocation || '').slice(0, 64),
          clientCreatedAt: msg.createdAt.slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      try {
        await batch.commit();
        notes = seed.notes;
        messages = seed.messages;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, notesPath);
      }
    }

    notes.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    messages = messages
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .slice(-400);

    const result = { messages, notes };
    saveLocalTeamCache(result);
    return result;
  }

  async loadInitialState(): Promise<LocalCollabCache> {
    const fbUser = auth.currentUser;
    if (fbUser) {
      await ensureUserProfile(fbUser);
      const data = await this.loadInitialStateForUid(fbUser.uid);
      this.emitEvent({
        type: 'team:init',
        messages: data.messages,
        notes: data.notes,
        onlineUsers: this.currentPresence ? [this.currentPresence] : undefined,
      });
      return data;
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

    const fbUser = auth.currentUser;
    if (!fbUser || !boundMessage.content) return;

    void (async () => {
      await ensureUserProfile(fbUser);
      const path = `users/${fbUser.uid}/teamMessages/${safeId}`;
      try {
        await setDoc(doc(db, 'users', fbUser.uid, 'teamMessages', safeId), {
          id: safeId,
          ownerId: fbUser.uid,
          channel: boundMessage.channel,
          sender: boundMessage.sender,
          senderRole: boundMessage.senderRole,
          content: boundMessage.content,
          assetCode: boundMessage.assetCode || '',
          branchLocation: boundMessage.branchLocation || '',
          clientCreatedAt: (boundMessage.createdAt || new Date().toISOString()).slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    })();
  }

  deleteChatMessage(id: string): void {
    const safeId = sanitizeDocId(id, 'msg');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      messages: cache.messages.filter((m) => m.id !== id && m.id !== safeId),
    });
    this.emitEvent({ type: 'chat:deleted', id: safeId });

    const fbUser = auth.currentUser;
    if (!fbUser) return;

    void (async () => {
      await ensureUserProfile(fbUser);
      const path = `users/${fbUser.uid}/teamMessages/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', fbUser.uid, 'teamMessages', safeId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    })();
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

    const fbUser = auth.currentUser;
    if (!fbUser) return;

    void (async () => {
      await ensureUserProfile(fbUser);
      const path = `users/${fbUser.uid}/itNotes/${safeId}`;
      const ref = doc(db, 'users', fbUser.uid, 'itNotes', safeId);
      const isUpdate = this.knownNoteIds.has(safeId);

      try {
        if (isUpdate) {
          await updateDoc(ref, {
            title: cleanedNote.title,
            content: cleanedNote.content,
            category: cleanedNote.category,
            branchLocation: cleanedNote.branchLocation || '',
            assetCode: cleanedNote.assetCode || '',
            author: cleanedNote.author,
            pinned: Boolean(cleanedNote.pinned),
            clientUpdatedAt: cleanedNote.updatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: fbUser.uid,
            title: cleanedNote.title,
            content: cleanedNote.content,
            category: cleanedNote.category,
            branchLocation: cleanedNote.branchLocation || '',
            assetCode: cleanedNote.assetCode || '',
            author: cleanedNote.author,
            pinned: Boolean(cleanedNote.pinned),
            clientCreatedAt: cleanedNote.createdAt,
            clientUpdatedAt: cleanedNote.updatedAt,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          this.knownNoteIds.add(safeId);
        }
      } catch (err) {
        handleFirestoreError(
          err,
          isUpdate ? OperationType.UPDATE : OperationType.CREATE,
          path
        );
      }
    })();
  }

  deleteNote(id: string): void {
    const safeId = sanitizeDocId(id, 'note');
    const cache = loadLocalTeamCache();
    saveLocalTeamCache({
      ...cache,
      notes: cache.notes.filter((n) => n.id !== id && n.id !== safeId),
    });
    this.emitEvent({ type: 'note:deleted', id: safeId });

    const fbUser = auth.currentUser;
    if (!fbUser) return;

    void (async () => {
      await ensureUserProfile(fbUser);
      const path = `users/${fbUser.uid}/itNotes/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', fbUser.uid, 'itNotes', safeId));
        this.knownNoteIds.delete(safeId);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    })();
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

  private teardownListeners(): void {
    if (this.unsubNotes) {
      this.unsubNotes();
      this.unsubNotes = null;
    }
    if (this.unsubMessages) {
      this.unsubMessages();
      this.unsubMessages = null;
    }
  }

  disconnect(): void {
    this.currentPresence = null;
    this.teardownListeners();
    this.knownNoteIds.clear();
    this.setConnected(false);
  }
}

export const teamSocket = new TeamFirestoreRealtimeClient();
