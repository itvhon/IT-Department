import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AssetBundle,
  CmmsDatabase,
  GoogleSheetLink,
  GoogleSheetTargetModule,
  MaintenanceTask,
} from '../types/cmms';
import {
  DEFAULT_ASSET_BUNDLES,
  DEFAULT_CHECKLIST,
  DEFAULT_GOOGLE_SHEET_LINKS,
  SEED_DATABASE,
} from '../data/seedData';
import { OperationType, auth, db, handleFirestoreError } from '../firebase';
import { ensureUserProfile } from './auth';

const STORAGE_KEY = 'opsmaint_cmms_db_v1';
const THEME_KEY = 'opsmaint_cmms_theme';

export interface CmmsStorageAdapter {
  readonly providerName: string;
  load(): Promise<CmmsDatabase>;
  save(db: CmmsDatabase): Promise<void>;
  reset(): Promise<CmmsDatabase>;
}

const SECTION_KEYS = [
  'assets',
  'maintenanceTasks',
  'spareParts',
  'disposalItems',
  'anydeskEntries',
  'radioEntries',
  'wifiAuthorizedDevices',
  'wifiVouchers',
  'helpdeskReports',
  'helpdeskTickets',
  'googleSheetLinks',
  'assetBundles',
] as const;

type CmmsSectionKey = (typeof SECTION_KEYS)[number];

const CHUNK_SIZE = 350;

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val !== undefined) {
        result[key] = stripUndefinedDeep(val);
      }
    }
    return result as T;
  }
  return value;
}

function buildSectionChunks(
  database: CmmsDatabase
): Array<{
  docId: string;
  section: CmmsSectionKey;
  chunkIndex: number;
  totalChunks: number;
  items: Record<string, unknown>[];
  digest: string;
}> {
  const chunks: Array<{
    docId: string;
    section: CmmsSectionKey;
    chunkIndex: number;
    totalChunks: number;
    items: Record<string, unknown>[];
    digest: string;
  }> = [];

  for (const section of SECTION_KEYS) {
    const rawArr = Array.isArray(database[section]) ? database[section] : [];
    const cleanedArr = stripUndefinedDeep(rawArr) as unknown as Record<string, unknown>[];
    const totalChunks = Math.max(1, Math.min(100, Math.ceil(cleanedArr.length / CHUNK_SIZE)));

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const slice = cleanedArr.slice(chunkIndex * CHUNK_SIZE, (chunkIndex + 1) * CHUNK_SIZE);
      const docId = `${section}__${chunkIndex}`;
      const digest = JSON.stringify({ section, chunkIndex, totalChunks, items: slice });
      chunks.push({
        docId,
        section,
        chunkIndex,
        totalChunks,
        items: slice,
        digest,
      });
    }
  }

  return chunks;
}

class FirestoreCmmsAdapter implements CmmsStorageAdapter {
  readonly providerName = 'firestore';
  private knownDocDigests = new Map<string, string>();
  private knownOwnerId: string | null = null;
  private pendingSaves = 0;
  private saveQueue: Promise<void> = Promise.resolve();
  private lastKnownUpdatedAtMs = 0;

  hasPendingSaves(): boolean {
    return this.pendingSaves > 0;
  }

  getLastKnownUpdatedAtMs(): number {
    return this.lastKnownUpdatedAtMs;
  }

  private resetKnownCacheIfUserChanged(uid: string): void {
    if (this.knownOwnerId !== uid) {
      this.knownOwnerId = uid;
      this.knownDocDigests.clear();
    }
  }

  private async requireVerifiedUid(): Promise<string> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Sign in with Google before accessing CMMS data.');
    }
    await ensureUserProfile(currentUser);
    return currentUser.uid;
  }

  private assembleFromChunkDocs(
    docs: Array<{
      id: string;
      section?: unknown;
      chunkIndex?: unknown;
      items?: unknown;
    }>
  ): CmmsDatabase | null {
    if (docs.length === 0) return null;

    const grouped = new Map<
      CmmsSectionKey,
      Array<{ chunkIndex: number; items: unknown[] }>
    >();

    for (const d of docs) {
      const sec = d.section as CmmsSectionKey;
      if (!SECTION_KEYS.includes(sec)) continue;
      const idx = typeof d.chunkIndex === 'number' ? d.chunkIndex : 0;
      const items = Array.isArray(d.items) ? d.items : [];
      const arr = grouped.get(sec) || [];
      arr.push({ chunkIndex: idx, items });
      grouped.set(sec, arr);
    }

    if (grouped.size === 0) return null;

    const partial: Partial<CmmsDatabase> = {};
    for (const section of SECTION_KEYS) {
      const list = grouped.get(section);
      if (!list) continue;
      list.sort((a, b) => a.chunkIndex - b.chunkIndex);
      const merged = list.flatMap((entry) => entry.items);
      (partial as Record<string, unknown>)[section] = merged;
    }

    return normalizeDatabase(partial);
  }

  async load(): Promise<CmmsDatabase> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      const fallbackRaw = this.readLocalMirror() ?? structuredClone(SEED_DATABASE);
      return normalizeDatabase(fallbackRaw);
    }

    const uid = await this.requireVerifiedUid();
    this.resetKnownCacheIfUserChanged(uid);
    const colPath = `users/${uid}/cmmsSections`;

    try {
      const q = query(collection(db, 'users', uid, 'cmmsSections'), where('ownerId', '==', uid));
      const snap = await getDocs(q);
      const chunkRecords: Array<{
        id: string;
        section?: unknown;
        chunkIndex?: unknown;
        totalChunks?: unknown;
        items?: unknown;
      }> = [];

      this.knownDocDigests.clear();
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        const section = data.section as CmmsSectionKey;
        const chunkIndex = typeof data.chunkIndex === 'number' ? data.chunkIndex : 0;
        const totalChunks = typeof data.totalChunks === 'number' ? data.totalChunks : 1;
        const items = Array.isArray(data.items) ? data.items : [];
        this.knownDocDigests.set(
          docSnap.id,
          JSON.stringify({ section, chunkIndex, totalChunks, items })
        );
        chunkRecords.push({
          id: docSnap.id,
          section,
          chunkIndex,
          totalChunks,
          items,
        });
      });

      const assembled = this.assembleFromChunkDocs(chunkRecords);
      if (assembled) {
        this.lastKnownUpdatedAtMs = Date.now();
        this.writeLocalMirror(assembled);
        return assembled;
      }

      // First login for this user: initialize Firestore from local mirror or seed dataset
      const initial = normalizeDatabase(this.readLocalMirror() ?? structuredClone(SEED_DATABASE));
      await this.persistDatabaseChunks(uid, initial);
      this.writeLocalMirror(initial);
      return initial;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colPath);
    }
  }

  private async persistDatabaseChunks(uid: string, payload: CmmsDatabase): Promise<void> {
    this.resetKnownCacheIfUserChanged(uid);
    const chunks = buildSectionChunks(payload);
    const desiredIds = new Set(chunks.map((c) => c.docId));
    const colPath = `users/${uid}/cmmsSections`;

    const ops: Array<{
      type: 'set' | 'update' | 'delete';
      docId: string;
      chunk?: (typeof chunks)[number];
    }> = [];

    for (const chunk of chunks) {
      const existingDigest = this.knownDocDigests.get(chunk.docId);
      if (existingDigest === chunk.digest) continue;
      ops.push({
        type: existingDigest !== undefined ? 'update' : 'set',
        docId: chunk.docId,
        chunk,
      });
    }

    for (const oldId of Array.from(this.knownDocDigests.keys())) {
      if (!desiredIds.has(oldId)) {
        ops.push({ type: 'delete', docId: oldId });
      }
    }

    if (ops.length === 0) return;

    // Commit in batches of up to 400 operations
    for (let i = 0; i < ops.length; i += 400) {
      const slice = ops.slice(i, i + 400);
      const batch = writeBatch(db);

      for (const op of slice) {
        const ref = doc(db, 'users', uid, 'cmmsSections', op.docId);
        if (op.type === 'delete') {
          batch.delete(ref);
        } else if (op.type === 'update' && op.chunk) {
          batch.update(ref, {
            chunkIndex: op.chunk.chunkIndex,
            totalChunks: op.chunk.totalChunks,
            items: op.chunk.items,
            updatedAt: serverTimestamp(),
          });
        } else if (op.type === 'set' && op.chunk) {
          batch.set(ref, {
            id: op.chunk.docId,
            ownerId: uid,
            section: op.chunk.section,
            chunkIndex: op.chunk.chunkIndex,
            totalChunks: op.chunk.totalChunks,
            items: op.chunk.items,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      try {
        await batch.commit();
        for (const op of slice) {
          if (op.type === 'delete') {
            this.knownDocDigests.delete(op.docId);
          } else if (op.chunk) {
            this.knownDocDigests.set(op.docId, op.chunk.digest);
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, colPath);
      }
    }

    this.lastKnownUpdatedAtMs = Date.now();
  }

  async save(database: CmmsDatabase): Promise<void> {
    this.pendingSaves += 1;
    const runSave = async () => {
      const nowIso = new Date().toISOString();
      const payload: CmmsDatabase = {
        ...normalizeDatabase(database),
        version: 1,
        updatedAt: nowIso,
      };
      this.writeLocalMirror(payload);

      if (!auth.currentUser) return;
      const uid = await this.requireVerifiedUid();
      await this.persistDatabaseChunks(uid, payload);
    };

    const nextInQueue = this.saveQueue.then(runSave, runSave);
    this.saveQueue = nextInQueue.then(
      () => undefined,
      () => undefined
    );

    try {
      await nextInQueue;
    } finally {
      this.pendingSaves = Math.max(0, this.pendingSaves - 1);
    }
  }

  async reset(): Promise<CmmsDatabase> {
    const fresh = normalizeDatabase(structuredClone(SEED_DATABASE));
    this.writeLocalMirror(fresh);
    if (auth.currentUser) {
      const uid = await this.requireVerifiedUid();
      await this.persistDatabaseChunks(uid, fresh);
    }
    return fresh;
  }

  subscribeSnapshot(onRemoteChange: (freshDb: CmmsDatabase) => void): () => void {
    const currentUser = auth.currentUser;
    if (!currentUser) return () => undefined;
    const uid = currentUser.uid;
    const colPath = `users/${uid}/cmmsSections`;

    const q = query(collection(db, 'users', uid, 'cmmsSections'), where('ownerId', '==', uid));
    let isInitial = true;

    return onSnapshot(
      q,
      (snapshot) => {
        if (isInitial) {
          isInitial = false;
          return;
        }
        if (this.hasPendingSaves() || snapshot.metadata.hasPendingWrites) {
          return;
        }
        if (snapshot.empty) return;

        const chunkRecords: Array<{
          id: string;
          section?: unknown;
          chunkIndex?: unknown;
          totalChunks?: unknown;
          items?: unknown;
        }> = [];

        this.resetKnownCacheIfUserChanged(uid);
        this.knownDocDigests.clear();

        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const section = data.section as CmmsSectionKey;
          const chunkIndex = typeof data.chunkIndex === 'number' ? data.chunkIndex : 0;
          const totalChunks = typeof data.totalChunks === 'number' ? data.totalChunks : 1;
          const items = Array.isArray(data.items) ? data.items : [];
          this.knownDocDigests.set(
            docSnap.id,
            JSON.stringify({ section, chunkIndex, totalChunks, items })
          );
          chunkRecords.push({ id: docSnap.id, section, chunkIndex, totalChunks, items });
        });

        const assembled = this.assembleFromChunkDocs(chunkRecords);
        if (assembled) {
          this.lastKnownUpdatedAtMs = Date.now();
          this.writeLocalMirror(assembled);
          onRemoteChange(assembled);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, colPath);
      }
    );
  }

  private readLocalMirror(): Partial<CmmsDatabase> | null {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CmmsDatabase>;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  private writeLocalMirror(database: CmmsDatabase): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(database));
    } catch {
      // local mirror storage is best-effort
    }
  }
}

function normalizeTask(task: MaintenanceTask, idx: number): MaintenanceTask {
  const hasStructuredChecklist =
    Array.isArray(task.checklistItems) &&
    task.checklistItems.length >= 18 &&
    Boolean(task.checklistItems[0]?.section);

  const checklistItems = hasStructuredChecklist
    ? task.checklistItems
    : DEFAULT_CHECKLIST.map((item) => ({
        ...item,
        checked: task.status === 'Done',
        remarks: '',
      }));

  const parsedYear =
    (Number.isFinite(Number(task.year)) && Number(task.year) > 1990 ? Number(task.year) : 0) ||
    Number((task.scheduledDate || '').slice(0, 4)) ||
    Number((task.actualDate || '').slice(0, 4)) ||
    Number((task.seqNumber || '').slice(0, 4)) ||
    2026;

  const validQuarter =
    task.quarter === 'Q1' || task.quarter === 'Q2' || task.quarter === 'Q3' || task.quarter === 'Q4'
      ? task.quarter
      : 'Q4';
  const normalizedTech = (task.technician as string) === 'Shem' ? 'Vhon' : task.technician;

  return {
    ...task,
    technician: normalizedTech,
    year: parsedYear,
    quarter: validQuarter,
    seqNumber: task.seqNumber || `${parsedYear}4TH-${String(idx + 1).padStart(2, '0')}`,
    formCode: task.formCode || 'INF-SUP-PRMC-2025 / SUP-PRMC-2022-00',
    checklistItems,
  };
}

const DEMO_VOUCHER_IDS = new Set(['wv-001', 'wv-002', 'wv-003', 'wv-004', 'wv-005', 'wv-006']);

export function normalizeDatabase(partial: Partial<CmmsDatabase>): CmmsDatabase {
  const rawTasks = Array.isArray(partial.maintenanceTasks)
    ? partial.maintenanceTasks
    : structuredClone(SEED_DATABASE.maintenanceTasks);
  const rawRadio = Array.isArray(partial.radioEntries) ? partial.radioEntries : structuredClone(SEED_DATABASE.radioEntries);
  const rawAuthDevices = Array.isArray(partial.wifiAuthorizedDevices)
    ? partial.wifiAuthorizedDevices
    : structuredClone(SEED_DATABASE.wifiAuthorizedDevices);
  const rawVouchers = Array.isArray(partial.wifiVouchers)
    ? partial.wifiVouchers.filter((v) => !DEMO_VOUCHER_IDS.has(v.id))
    : [];

  return {
    version: typeof partial.version === 'number' ? partial.version : 1,
    updatedAt: typeof partial.updatedAt === 'string' ? partial.updatedAt : new Date().toISOString(),
    assets: Array.isArray(partial.assets) ? partial.assets : structuredClone(SEED_DATABASE.assets),
    maintenanceTasks: rawTasks.map(normalizeTask),
    spareParts: Array.isArray(partial.spareParts) ? partial.spareParts : structuredClone(SEED_DATABASE.spareParts),
    disposalItems: Array.isArray(partial.disposalItems) ? partial.disposalItems : structuredClone(SEED_DATABASE.disposalItems),
    anydeskEntries: Array.isArray(partial.anydeskEntries) ? partial.anydeskEntries : structuredClone(SEED_DATABASE.anydeskEntries),
    radioEntries: rawRadio.map((r) => r.personnelOrUnit === 'Mac / Francis / Shem' ? { ...r, personnelOrUnit: 'Mac / Francis / Vhon' } : r),
    wifiAuthorizedDevices: rawAuthDevices.map((d) => d.employeeName === 'Shem Navarro' ? { ...d, employeeName: 'Vhon' } : d),
    wifiVouchers: rawVouchers,
    helpdeskReports: Array.isArray(partial.helpdeskReports) && partial.helpdeskReports.length > 0
      ? partial.helpdeskReports
      : structuredClone(SEED_DATABASE.helpdeskReports),
    helpdeskTickets: Array.isArray(partial.helpdeskTickets) ? partial.helpdeskTickets : [],
    googleSheetLinks: Array.isArray(partial.googleSheetLinks)
      ? normalizeGoogleSheetLinks(partial.googleSheetLinks)
      : structuredClone(DEFAULT_GOOGLE_SHEET_LINKS),
    assetBundles: Array.isArray(partial.assetBundles)
      ? normalizeAssetBundles(partial.assetBundles)
      : structuredClone(DEFAULT_ASSET_BUNDLES),
  };
}

function normalizeAssetBundles(raw: AssetBundle[]): AssetBundle[] {
  return raw
    .filter((b) => b && typeof b.bundleCode === 'string')
    .map((b, idx) => ({
      id: b.id || `bnd-custom-${idx + 1}`,
      bundleCode: (b.bundleCode || `SET-${String(idx + 1).padStart(3, '0')}`).trim(),
      bundleName: (b.bundleName || 'Computer Set Bundle').trim(),
      assigneeName: (b.assigneeName || 'Unassigned').trim(),
      department: b.department ? String(b.department).trim() : '',
      branchLocation: (b.branchLocation || 'Main').trim(),
      issuedDate: b.issuedDate || '',
      registryAssets: Array.isArray(b.registryAssets) ? b.registryAssets : [],
      accessories: Array.isArray(b.accessories)
        ? b.accessories.map((acc, aIdx) => ({
            id: acc.id || `acc-${idx + 1}-${aIdx + 1}`,
            name: (acc.name || 'Accessory').trim(),
            category: acc.category || 'Other',
            quantity: Math.max(1, Number(acc.quantity) || 1),
            brandModel: acc.brandModel ? String(acc.brandModel).trim() : '',
            serialNumber: acc.serialNumber ? String(acc.serialNumber).trim() : '',
          }))
        : [],
      notes: b.notes ? String(b.notes).trim() : '',
      updatedAt: b.updatedAt || new Date().toISOString(),
    }));
}

const VALID_SHEET_MODULES = new Set<GoogleSheetTargetModule>(['helpdesk', 'maintenance', 'assets', 'comms', 'dashboard']);

function normalizeGoogleSheetLinks(raw: GoogleSheetLink[]): GoogleSheetLink[] {
  return raw
    .filter((item) => item && typeof item.url === 'string' && item.url.trim().length > 0)
    .map((item, idx) => {
      const trimmedUrl = item.url.trim();
      const safeUrl = /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`;
      const target = VALID_SHEET_MODULES.has(item.moduleTarget) ? item.moduleTarget : 'dashboard';
      return {
        id: item.id || `gs-custom-${idx + 1}`,
        label: (item.label || '').trim() || 'Untitled Google Sheet',
        url: safeUrl,
        moduleTarget: target,
        description: item.description ? String(item.description).trim() : '',
        isDefault: Boolean(item.isDefault),
      };
    });
}

const firestoreAdapter = new FirestoreCmmsAdapter();
export const storageAdapter: CmmsStorageAdapter = firestoreAdapter;

export function notifyCmmsStateChanged(_updatedAt?: string): void {
  // Firestore onSnapshot notifies across devices automatically
}

export function subscribeCmmsStateSync(
  onRemoteChange: (freshDb: CmmsDatabase) => void
): () => void {
  return firestoreAdapter.subscribeSnapshot(onRemoteChange);
}

export function loadThemePreference(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export function saveThemePreference(theme: 'light' | 'dark'): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore storage errors
  }
}
