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
import { ensureUserProfileReady } from './auth';

const STORAGE_KEY = 'opsmaint_cmms_db_v1';
const THEME_KEY = 'opsmaint_cmms_theme';
const CHUNK_SIZE = 300;

const CMMS_SECTION_KEYS = [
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

type CmmsSectionKey = (typeof CMMS_SECTION_KEYS)[number];

export interface CmmsStorageAdapter {
  readonly providerName: string;
  load(): Promise<CmmsDatabase>;
  save(db: CmmsDatabase): Promise<void>;
  reset(): Promise<CmmsDatabase>;
}

function sanitizeFirestoreValue<T>(value: T): T {
  if (value === null || value === undefined) {
    return null as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeFirestoreValue(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = sanitizeFirestoreValue(v);
    }
    return out as T;
  }
  return value;
}

function isOfflineFirestoreError(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network')
  );
}

class FirestoreCmmsAdapter implements CmmsStorageAdapter {
  readonly providerName = 'firebase-firestore';
  private saveQueue: Promise<void> = Promise.resolve();
  private knownChunkIdsByUid = new Map<string, Set<string>>();

  async load(): Promise<CmmsDatabase> {
    const uid = await ensureUserProfileReady();
    if (uid) {
      const path = `users/${uid}/cmmsSections`;
      try {
        const q = query(
          collection(db, 'users', uid, 'cmmsSections'),
          where('ownerId', '==', uid)
        );
        const snapshot = await getDocs(q);
        const knownIds = new Set<string>();
        const sectionChunks = new Map<
          string,
          Array<{ chunkIndex: number; items: unknown[] }>
        >();

        snapshot.forEach((docSnap) => {
          knownIds.add(docSnap.id);
          const data = docSnap.data() as {
            section?: string;
            chunkIndex?: number;
            items?: unknown[];
          };
          if (data?.section && Array.isArray(data.items)) {
            const list = sectionChunks.get(data.section) ?? [];
            list.push({
              chunkIndex: typeof data.chunkIndex === 'number' ? data.chunkIndex : 0,
              items: data.items,
            });
            sectionChunks.set(data.section, list);
          }
        });

        this.knownChunkIdsByUid.set(uid, knownIds);

        if (snapshot.size > 0) {
          const assembled: Partial<CmmsDatabase> = {};
          for (const key of CMMS_SECTION_KEYS) {
            const chunks = sectionChunks.get(key);
            if (!chunks) continue;
            chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
            (assembled as Record<string, unknown[]>)[key] = chunks.flatMap(
              (c) => c.items
            );
          }
          const normalized = normalizeDatabase(assembled);
          this.writeLocalMirror(normalized);
          return normalized;
        }
      } catch (err) {
        if (!isOfflineFirestoreError(err)) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      }
    }

    const fallbackRaw = this.readLocalMirror() ?? structuredClone(SEED_DATABASE);
    return normalizeDatabase(fallbackRaw);
  }

  async save(database: CmmsDatabase): Promise<void> {
    const runSave = async () => {
      const nowIso = new Date().toISOString();
      const payload: CmmsDatabase = {
        ...normalizeDatabase(database),
        version: 1,
        updatedAt: nowIso,
      };
      this.writeLocalMirror(payload);

      const uid = await ensureUserProfileReady();
      if (!uid) return;

      const knownIds = this.knownChunkIdsByUid.get(uid) ?? new Set<string>();
      const desiredIds = new Set<string>();

      for (const section of CMMS_SECTION_KEYS) {
        const rawList = Array.isArray(payload[section]) ? payload[section] : [];
        const cleanList = rawList.map((item) =>
          sanitizeFirestoreValue(item as unknown as Record<string, unknown>)
        );

        const chunks: Array<Array<Record<string, unknown>>> = [];
        for (let i = 0; i < cleanList.length; i += CHUNK_SIZE) {
          chunks.push(cleanList.slice(i, i + CHUNK_SIZE));
        }
        if (chunks.length === 0) {
          chunks.push([]);
        }
        const totalChunks = chunks.length;

        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
          const chunkId = `${section}__${chunkIndex}`;
          desiredIds.add(chunkId);
          const docPath = `users/${uid}/cmmsSections/${chunkId}`;
          const docRef = doc(db, 'users', uid, 'cmmsSections', chunkId);

          try {
            if (knownIds.has(chunkId)) {
              await updateDoc(docRef, {
                chunkIndex,
                totalChunks,
                items: chunks[chunkIndex],
                updatedAt: serverTimestamp(),
              });
            } else {
              await setDoc(docRef, {
                id: chunkId,
                ownerId: uid,
                section,
                chunkIndex,
                totalChunks,
                items: chunks[chunkIndex],
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              knownIds.add(chunkId);
            }
          } catch (err) {
            if (isOfflineFirestoreError(err)) {
              return;
            }
            const code =
              typeof err === 'object' && err !== null && 'code' in err
                ? String((err as { code?: unknown }).code || '')
                : '';
            if (code === 'not-found') {
              await setDoc(docRef, {
                id: chunkId,
                ownerId: uid,
                section,
                chunkIndex,
                totalChunks,
                items: chunks[chunkIndex],
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              knownIds.add(chunkId);
            } else {
              handleFirestoreError(err, OperationType.WRITE, docPath);
            }
          }
        }
      }

      for (const existingId of Array.from(knownIds)) {
        if (!desiredIds.has(existingId)) {
          const docPath = `users/${uid}/cmmsSections/${existingId}`;
          try {
            await deleteDoc(doc(db, 'users', uid, 'cmmsSections', existingId));
            knownIds.delete(existingId);
          } catch (err) {
            if (!isOfflineFirestoreError(err)) {
              handleFirestoreError(err, OperationType.DELETE, docPath);
            }
          }
        }
      }

      this.knownChunkIdsByUid.set(uid, knownIds);
    };

    const nextInQueue = this.saveQueue.then(runSave, runSave);
    this.saveQueue = nextInQueue.then(
      () => undefined,
      () => undefined
    );
    await nextInQueue;
  }

  async reset(): Promise<CmmsDatabase> {
    const fresh = normalizeDatabase(structuredClone(SEED_DATABASE));
    await this.save(fresh);
    return fresh;
  }

  subscribeSnapshot(onRemoteChange: (freshDb: CmmsDatabase) => void): () => void {
    const uid = auth.currentUser?.uid;
    if (!uid) return () => undefined;

    const path = `users/${uid}/cmmsSections`;
    const q = query(
      collection(db, 'users', uid, 'cmmsSections'),
      where('ownerId', '==', uid)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        if (snapshot.metadata.hasPendingWrites || snapshot.empty) return;
        const knownIds = new Set<string>();
        const sectionChunks = new Map<
          string,
          Array<{ chunkIndex: number; items: unknown[] }>
        >();

        snapshot.forEach((docSnap) => {
          knownIds.add(docSnap.id);
          const data = docSnap.data() as {
            section?: string;
            chunkIndex?: number;
            items?: unknown[];
          };
          if (data?.section && Array.isArray(data.items)) {
            const list = sectionChunks.get(data.section) ?? [];
            list.push({
              chunkIndex: typeof data.chunkIndex === 'number' ? data.chunkIndex : 0,
              items: data.items,
            });
            sectionChunks.set(data.section, list);
          }
        });

        this.knownChunkIdsByUid.set(uid, knownIds);
        const assembled: Partial<CmmsDatabase> = {};
        for (const key of CMMS_SECTION_KEYS) {
          const chunks = sectionChunks.get(key);
          if (!chunks) continue;
          chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
          (assembled as Record<string, unknown[]>)[key] = chunks.flatMap(
            (c) => c.items
          );
        }
        const normalized = normalizeDatabase(assembled);
        this.writeLocalMirror(normalized);
        onRemoteChange(normalized);
      },
      (error) => {
        if (!isOfflineFirestoreError(error)) {
          handleFirestoreError(error, OperationType.GET, path);
        }
      }
    );

    return unsubscribe;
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
  const rawRadio = Array.isArray(partial.radioEntries)
    ? partial.radioEntries
    : structuredClone(SEED_DATABASE.radioEntries);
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
    spareParts: Array.isArray(partial.spareParts)
      ? partial.spareParts
      : structuredClone(SEED_DATABASE.spareParts),
    disposalItems: Array.isArray(partial.disposalItems)
      ? partial.disposalItems
      : structuredClone(SEED_DATABASE.disposalItems),
    anydeskEntries: Array.isArray(partial.anydeskEntries)
      ? partial.anydeskEntries
      : structuredClone(SEED_DATABASE.anydeskEntries),
    radioEntries: rawRadio.map((r) =>
      r.personnelOrUnit === 'Mac / Francis / Shem'
        ? { ...r, personnelOrUnit: 'Mac / Francis / Vhon' }
        : r
    ),
    wifiAuthorizedDevices: rawAuthDevices.map((d) =>
      d.employeeName === 'Shem Navarro' ? { ...d, employeeName: 'Vhon' } : d
    ),
    wifiVouchers: rawVouchers,
    helpdeskReports:
      Array.isArray(partial.helpdeskReports) && partial.helpdeskReports.length > 0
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

const VALID_SHEET_MODULES = new Set<GoogleSheetTargetModule>([
  'helpdesk',
  'maintenance',
  'assets',
  'comms',
  'dashboard',
]);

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

const firestoreCmmsAdapter = new FirestoreCmmsAdapter();
export const storageAdapter: CmmsStorageAdapter = firestoreCmmsAdapter;

export function notifyCmmsStateChanged(_updatedAt?: string): void {
  // Handled via Firestore snapshots
}

export function subscribeCmmsStateSync(
  onRemoteChange: (freshDb: CmmsDatabase) => void
): () => void {
  return firestoreCmmsAdapter.subscribeSnapshot(onRemoteChange);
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
