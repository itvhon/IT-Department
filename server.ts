import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import type { Request, Response } from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  type Content,
  type FunctionDeclaration,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
  Type,
} from '@google/genai';
import {
  DEFAULT_ASSET_BUNDLES,
  DEFAULT_CHECKLIST,
  DEFAULT_GOOGLE_SHEET_LINKS,
  SEED_DATABASE,
} from './src/data/seedData.ts';
import type {
  AgentChatId,
  AgentExecutedAction,
  CmmsDatabase,
  CmmsDelta,
  DeltaSeverity,
  DeltaStatus,
  ItNote,
  MonitorState,
  NoteCategory,
  TeamChatMessage,
  VoucherDeviceType,
  WifiVoucherSubmission,
} from './src/types/cmms.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MONITOR_STATE_ID = 'cmms_default';
const ADMIN_EMAIL = 'aspalacios.ttc@gmail.com';

const DATA_DIR = path.resolve(__dirname, '.data');
const VOUCHERS_DATA_FILE = path.join(DATA_DIR, 'vouchers.json');
const ALLOWED_EMAILS_FILE = path.join(DATA_DIR, 'allowed-emails.json');
const MAX_ALLOWED_EMAILS = 250;
const EMAIL_FORMAT_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  ensureDataDir();
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(
    tmpFile,
    JSON.stringify(data, null, 2),
    mode !== undefined ? { encoding: 'utf8', mode } : 'utf8'
  );
  fs.renameSync(tmpFile, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface AllowedEmailEntry {
  email: string;
  label: string;
  addedBy: string;
  addedAt: string;
  isAdmin?: boolean;
}

interface AllowedEmailsStore {
  entries: AllowedEmailEntry[];
  updatedAt: string;
}

function normalizeApprovedEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 160) return '';
  if (/[\s<>'"\\;\x00-\x1f\x7f]/.test(trimmed)) return '';
  if (trimmed.includes('..')) return '';
  if (!EMAIL_FORMAT_REGEX.test(trimmed)) return '';
  return trimmed;
}

function sanitizeEmailLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 80);
}

function buildSortedAllowedEntries(entries: AllowedEmailEntry[]): AllowedEmailEntry[] {
  const map = new Map<string, AllowedEmailEntry>();
  const nowIso = new Date().toISOString();

  for (const item of entries) {
    const email = normalizeApprovedEmail(item?.email);
    if (!email || email === ADMIN_EMAIL) continue;
    map.set(email, {
      email,
      label: sanitizeEmailLabel(item?.label),
      addedBy: sanitizeEmailLabel(item?.addedBy) || ADMIN_EMAIL,
      addedAt:
        typeof item?.addedAt === 'string' && !Number.isNaN(Date.parse(item.addedAt))
          ? item.addedAt
          : nowIso,
      isAdmin: false,
    });
  }

  const others = Array.from(map.values())
    .sort((a, b) => a.email.localeCompare(b.email))
    .slice(0, MAX_ALLOWED_EMAILS - 1);

  const existingAdmin = entries.find(
    (item) => normalizeApprovedEmail(item?.email) === ADMIN_EMAIL
  );
  const adminEntry: AllowedEmailEntry = {
    email: ADMIN_EMAIL,
    label: sanitizeEmailLabel(existingAdmin?.label) || 'Primary IT Administrator',
    addedBy: 'System',
    addedAt:
      existingAdmin?.addedAt && !Number.isNaN(Date.parse(existingAdmin.addedAt))
        ? existingAdmin.addedAt
        : nowIso,
    isAdmin: true,
  };

  return [adminEntry, ...others];
}

let cachedAllowedEmailsStore: AllowedEmailsStore | null = null;

function getAllowedEmailsStore(): AllowedEmailsStore {
  if (cachedAllowedEmailsStore) {
    return cachedAllowedEmailsStore;
  }

  const fileExists = fs.existsSync(ALLOWED_EMAILS_FILE);
  const existing = readJsonSafe<Partial<AllowedEmailsStore>>(ALLOWED_EMAILS_FILE);

  if (fileExists && existing && Array.isArray(existing.entries)) {
    const normalizedEntries = buildSortedAllowedEntries(existing.entries);
    const store: AllowedEmailsStore = {
      entries: normalizedEntries,
      updatedAt:
        typeof existing.updatedAt === 'string' && !Number.isNaN(Date.parse(existing.updatedAt))
          ? existing.updatedAt
          : new Date().toISOString(),
    };
    cachedAllowedEmailsStore = store;
    return store;
  }

  const seedEntries: AllowedEmailEntry[] = [];
  const envSeed = String(process.env.APPROVED_LOGIN_EMAILS || '').trim();
  if (envSeed) {
    for (const part of envSeed.split(',')) {
      const email = normalizeApprovedEmail(part);
      if (email && email !== ADMIN_EMAIL) {
        seedEntries.push({
          email,
          label: 'Pre-approved Operator',
          addedBy: 'Environment Seed',
          addedAt: new Date().toISOString(),
          isAdmin: false,
        });
      }
    }
  }

  const initial: AllowedEmailsStore = {
    entries: buildSortedAllowedEntries(seedEntries),
    updatedAt: new Date().toISOString(),
  };
  try {
    writeJsonAtomic(ALLOWED_EMAILS_FILE, initial, 0o600);
  } catch (err) {
    console.error('Failed to initialize allowed-emails.json:', err);
  }
  cachedAllowedEmailsStore = initial;
  return initial;
}

function saveAllowedEmailsStore(entries: AllowedEmailEntry[]): AllowedEmailsStore {
  const next: AllowedEmailsStore = {
    entries: buildSortedAllowedEntries(entries),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(ALLOWED_EMAILS_FILE, next, 0o600);
  cachedAllowedEmailsStore = next;
  return next;
}

function isEmailApproved(email: string): boolean {
  const normalized = normalizeApprovedEmail(email);
  if (!normalized) return false;
  if (normalized === ADMIN_EMAIL) return true;
  const store = getAllowedEmailsStore();
  return store.entries.some((entry) => entry.email === normalized);
}

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig = readJsonSafe<{ projectId?: string }>(firebaseConfigPath) || {};
const FIREBASE_PROJECT_ID =
  typeof firebaseConfig.projectId === 'string' ? firebaseConfig.projectId.trim() : '';

if (
  FIREBASE_PROJECT_ID &&
  FIREBASE_PROJECT_ID !== 'remixed-project-id' &&
  !getApps().length
) {
  initializeApp({ projectId: FIREBASE_PROJECT_ID });
}

// ---------- Firebase Auth Token Verification ----------

export interface ServerAuthUser {
  uid: string;
  email: string;
  displayName: string;
  role: string;
}

interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

function extractBearerToken(req: Request): string {
  const authHeader = String(req.headers.authorization || '').trim();
  return authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
}

async function verifyFirebaseToken(
  req: Request,
  res: Response
): Promise<VerifiedFirebaseIdentity | null> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      error: 'Unauthorized: Firebase ID token required.',
    });
    return null;
  }

  if (
    !FIREBASE_PROJECT_ID ||
    FIREBASE_PROJECT_ID === 'remixed-project-id' ||
    !getApps().length
  ) {
    res.status(503).json({
      error: 'Firebase project configuration is not initialized on the server.',
    });
    return null;
  }

  try {
    const decoded = await getAuth().verifyIdToken(token);
    const email = normalizeApprovedEmail(decoded.email || '');
    const emailVerified = decoded.email_verified === true;
    if (!email || !emailVerified) {
      res.status(403).json({
        ok: false,
        approved: false,
        code: 'EMAIL_NOT_VERIFIED',
        error: 'Access denied: a verified Google email address is required.',
      });
      return null;
    }

    const fallbackName = email.split('@')[0] || 'IT Operator';
    const displayName = String(decoded.name || fallbackName).trim().slice(0, 80);
    const isAdmin = email === ADMIN_EMAIL && emailVerified;
    return {
      uid: decoded.uid,
      email,
      displayName,
      emailVerified,
      isAdmin,
    };
  } catch {
    res.status(401).json({
      error: 'Unauthorized: invalid or expired Firebase ID token.',
    });
    return null;
  }
}

async function requireFirebaseAuth(
  req: Request,
  res: Response
): Promise<ServerAuthUser | null> {
  const verified = await verifyFirebaseToken(req, res);
  if (!verified) return null;

  if (!isEmailApproved(verified.email)) {
    res.status(403).json({
      ok: false,
      approved: false,
      code: 'EMAIL_NOT_APPROVED',
      error: `Access denied: ${verified.email} is not on the approved login list. Contact the IT administrator (${ADMIN_EMAIL}).`,
    });
    return null;
  }

  return {
    uid: verified.uid,
    email: verified.email,
    displayName: verified.displayName,
    role: verified.isAdmin ? 'IT Lead' : 'IT Operator',
  };
}

async function requireAdminAuth(
  req: Request,
  res: Response
): Promise<ServerAuthUser | null> {
  const user = await requireFirebaseAuth(req, res);
  if (!user) return null;
  if (user.role !== 'IT Lead' || user.email.toLowerCase() !== ADMIN_EMAIL) {
    res.status(403).json({
      error: 'Administrator access required to manage approved login emails.',
    });
    return null;
  }
  return user;
}

// ---------- CMMS State Store ----------

interface CmmsStateStore {
  version: number;
  updatedAt: string;
  updatedBy: string;
  payload: CmmsDatabase;
}

function normalizeCmmsPayloadServer(partial: Partial<CmmsDatabase>): CmmsDatabase {
  const rawTasks = Array.isArray(partial.maintenanceTasks)
    ? partial.maintenanceTasks
    : structuredClone(SEED_DATABASE.maintenanceTasks);

  const maintenanceTasks = rawTasks.map((task, idx) => {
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
      (Number.isFinite(Number(task.year)) && Number(task.year) > 1990
        ? Number(task.year)
        : 0) ||
      Number((task.scheduledDate || '').slice(0, 4)) ||
      Number((task.actualDate || '').slice(0, 4)) ||
      Number((task.seqNumber || '').slice(0, 4)) ||
      2026;
    const validQuarter =
      task.quarter === 'Q1' ||
      task.quarter === 'Q2' ||
      task.quarter === 'Q3' ||
      task.quarter === 'Q4'
        ? task.quarter
        : 'Q4';

    return {
      ...task,
      year: parsedYear,
      quarter: validQuarter,
      seqNumber:
        task.seqNumber || `${parsedYear}4TH-${String(idx + 1).padStart(2, '0')}`,
      formCode: task.formCode || 'INF-SUP-PRMC-2025 / SUP-PRMC-2022-00',
      checklistItems,
    };
  });

  return {
    version: typeof partial.version === 'number' ? partial.version : 1,
    updatedAt:
      typeof partial.updatedAt === 'string' && partial.updatedAt
        ? partial.updatedAt
        : new Date().toISOString(),
    assets: Array.isArray(partial.assets)
      ? partial.assets
      : structuredClone(SEED_DATABASE.assets),
    maintenanceTasks,
    spareParts: Array.isArray(partial.spareParts)
      ? partial.spareParts
      : structuredClone(SEED_DATABASE.spareParts),
    disposalItems: Array.isArray(partial.disposalItems)
      ? partial.disposalItems
      : structuredClone(SEED_DATABASE.disposalItems),
    anydeskEntries: Array.isArray(partial.anydeskEntries)
      ? partial.anydeskEntries
      : structuredClone(SEED_DATABASE.anydeskEntries),
    radioEntries: Array.isArray(partial.radioEntries)
      ? partial.radioEntries
      : structuredClone(SEED_DATABASE.radioEntries),
    wifiAuthorizedDevices: Array.isArray(partial.wifiAuthorizedDevices)
      ? partial.wifiAuthorizedDevices
      : structuredClone(SEED_DATABASE.wifiAuthorizedDevices),
    wifiVouchers: Array.isArray(partial.wifiVouchers) ? partial.wifiVouchers : [],
    helpdeskReports:
      Array.isArray(partial.helpdeskReports) && partial.helpdeskReports.length > 0
        ? partial.helpdeskReports
        : structuredClone(SEED_DATABASE.helpdeskReports),
    helpdeskTickets: Array.isArray(partial.helpdeskTickets)
      ? partial.helpdeskTickets
      : [],
    googleSheetLinks: Array.isArray(partial.googleSheetLinks)
      ? partial.googleSheetLinks
      : structuredClone(DEFAULT_GOOGLE_SHEET_LINKS),
    assetBundles: Array.isArray(partial.assetBundles)
      ? partial.assetBundles
      : structuredClone(DEFAULT_ASSET_BUNDLES),
  };
}

// Request-scoped CMMS and monitor store structures (persistence handled in Firestore)

interface MonitorStore {
  monitorState: MonitorState;
  deltas: CmmsDelta[];
}

// ---------- Wi-Fi Voucher Submissions Store ----------

interface VouchersStore {
  submissions: WifiVoucherSubmission[];
}

const VALID_DEVICE_TYPES = new Set<VoucherDeviceType>([
  'Company Laptop',
  'Company Phone',
  'Personal Phone',
  'Tablet',
  'Guest Device',
]);

function ensureVouchersStore(): VouchersStore {
  const existing = readJsonSafe<Partial<VouchersStore>>(VOUCHERS_DATA_FILE);
  if (existing && Array.isArray(existing.submissions)) {
    return { submissions: existing.submissions.slice(0, 500) };
  }
  const initial: VouchersStore = { submissions: [] };
  try {
    writeJsonAtomic(VOUCHERS_DATA_FILE, initial);
  } catch (err) {
    console.error('Failed to initialize vouchers.json:', err);
  }
  return initial;
}

function saveVouchersStore(store: VouchersStore): void {
  store.submissions = store.submissions
    .slice()
    .sort(
      (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
    )
    .slice(0, 500);
  writeJsonAtomic(VOUCHERS_DATA_FILE, store);
}

// ---------- Team Collaboration Request Context ----------

interface TeamCollabStore {
  version: number;
  messages: TeamChatMessage[];
  notes: ItNote[];
}

const VALID_NOTE_CATEGORIES = new Set<NoteCategory>([
  'Handover',
  'Runbook',
  'Incident',
  'Maintenance',
  'Config',
]);

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// ---------- Delta Collection & Summarization ----------

interface RawDeltaCandidate {
  sourceKey: string;
  sourceTable: string;
  sourceId: string;
  changedAt: string;
  fallbackCategory: string;
  fallbackSeverity: DeltaSeverity;
  fallbackTitle: string;
  fallbackSummary: string;
  excerpt: Record<string, unknown>;
}

function collectDeltasSinceFromStores(
  stores: {
    cmms: CmmsStateStore;
    team: TeamCollabStore;
    vouchers: VouchersStore;
  },
  watermarkIso: string
): RawDeltaCandidate[] {
  const watermarkMs = Date.parse(watermarkIso) || 0;
  const candidates: RawDeltaCandidate[] = [];

  // 1. Check CMMS workspace snapshot
  const cmmsChangedAt = stores.cmms.updatedAt;
  const cmmsChangedMs = Date.parse(cmmsChangedAt) || 0;
  if (cmmsChangedMs > watermarkMs) {
    const payload = stores.cmms.payload;
    const assets = payload.assets ?? [];
    const tasks = payload.maintenanceTasks ?? [];
    const parts = payload.spareParts ?? [];
    const tickets = payload.helpdeskTickets ?? [];

    const downOrDegradedAssets = assets.filter((a) =>
      ['DOWN', 'DEGRADED', 'MAINTENANCE'].includes(String(a.operationalStatus || ''))
    );
    const pendingPm = tasks.filter((t) => String(t.status || '') === 'Pending');
    const urgentParts = parts.filter(
      (p) => Boolean(p.isUrgent) || Number(p.stockLeft ?? 0) === 0
    );
    const openTickets = tickets.filter((t) => {
      const st = String(t.status || '').toLowerCase();
      return Boolean(st) && st !== 'done' && st !== 'resolved' && st !== 'closed';
    });

    candidates.push({
      sourceKey: `cmms_state:1:${cmmsChangedAt}`,
      sourceTable: 'cmms_state',
      sourceId: '1',
      changedAt: cmmsChangedAt,
      fallbackCategory: 'Assets & Fleet',
      fallbackSeverity: downOrDegradedAssets.some((a) => a.operationalStatus === 'DOWN')
        ? 'critical'
        : downOrDegradedAssets.length > 0
        ? 'warning'
        : 'info',
      fallbackTitle: `CMMS Workspace Updated (${assets.length} assets)`,
      fallbackSummary: `${downOrDegradedAssets.length} down/degraded asset(s), ${pendingPm.length} pending PM task(s), ${urgentParts.length} urgent spare(s), and ${openTickets.length} open helpdesk ticket(s).`,
      excerpt: {
        snapshotUpdatedAt: cmmsChangedAt,
        totalAssets: assets.length,
        downOrDegradedAssets: downOrDegradedAssets.slice(0, 8).map((a) => ({
          assetCode: a.assetCode,
          equipmentName: a.equipmentName,
          branch: a.branchLocation,
          status: a.operationalStatus,
          condition: a.condition,
        })),
        urgentPartsCount: urgentParts.length,
        urgentParts: urgentParts.slice(0, 8).map((p) => ({
          item: p.item,
          stockLeft: p.stockLeft,
          requestQuantity: p.requestQuantity,
          isUrgent: p.isUrgent,
        })),
        openHelpdeskCount: openTickets.length,
        openTickets: openTickets.slice(0, 6).map((t) => ({
          ticketNo: t.ticketNo,
          branch: t.branchLocation,
          category: t.category,
          description: String(t.description || '').slice(0, 120),
          status: t.status,
        })),
        pendingPmCount: pendingPm.length,
      },
    });
  }

  // 2. Check Wi-Fi voucher portal submissions
  for (const sub of stores.vouchers.submissions) {
    const subMs = Date.parse(sub.submittedAt) || 0;
    if (subMs > watermarkMs) {
      candidates.push({
        sourceKey: `wifi_voucher_submissions:${sub.id}:${sub.submittedAt}`,
        sourceTable: 'wifi_voucher_submissions',
        sourceId: sub.id,
        changedAt: sub.submittedAt,
        fallbackCategory: 'Wi-Fi Portal',
        fallbackSeverity: 'info',
        fallbackTitle: `Wi-Fi Check-In: ${sub.fullName}`,
        fallbackSummary: `Voucher ${sub.voucherCode || 'N/A'} · ${sub.deviceType} at ${sub.branchLocation || 'Main'}.`,
        excerpt: { ...sub },
      });
    }
  }

  // 3. Check IT notes
  for (const note of stores.team.notes) {
    const noteMs = Date.parse(note.updatedAt) || 0;
    if (noteMs > watermarkMs) {
      candidates.push({
        sourceKey: `it_notes:${note.id}:${note.updatedAt}`,
        sourceTable: 'it_notes',
        sourceId: note.id,
        changedAt: note.updatedAt,
        fallbackCategory: 'IT Comms & Notes',
        fallbackSeverity: note.category === 'Incident' ? 'warning' : 'info',
        fallbackTitle: `IT Note: ${note.title}`,
        fallbackSummary: `${note.category} by ${note.author} (${note.branchLocation || 'All Branches'}).`,
        excerpt: {
          ...note,
          content: note.content.slice(0, 400),
        },
      });
    }
  }

  // 4. Check Team chat messages
  for (const msg of stores.team.messages) {
    const msgMs = Date.parse(msg.createdAt) || 0;
    if (msgMs > watermarkMs) {
      candidates.push({
        sourceKey: `team_chat_messages:${msg.id}:${msg.createdAt}`,
        sourceTable: 'team_chat_messages',
        sourceId: msg.id,
        changedAt: msg.createdAt,
        fallbackCategory: 'IT Comms & Notes',
        fallbackSeverity: 'info',
        fallbackTitle: `Team Chat (#${msg.channel})`,
        fallbackSummary: `${msg.sender}: ${msg.content.slice(0, 160)}`,
        excerpt: {
          ...msg,
          content: msg.content.slice(0, 400),
        },
      });
    }
  }

  return candidates
    .sort((a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime())
    .slice(0, 25);
}

// ---------- Gemini Helpers & Guardrails ----------

class GeminiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiAuthError';
  }
}

class GeminiQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiQuotaError';
  }
}

function hasConfiguredGeminiApiKey(): boolean {
  const raw = process.env.GEMINI_API_KEY || '';
  const apiKey = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

function getValidatedGeminiApiKey(): string {
  const raw = process.env.GEMINI_API_KEY || '';
  const apiKey = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiAuthError(
      'GEMINI_API_KEY is missing or empty on the server. Add a valid Gemini API key in Settings > Secrets.'
    );
  }
  return apiKey;
}

function sanitizeGeminiErrorDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = e.status ?? e.code;
  const rawMsg = String(e.message || '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .replace(/AQ\.[0-9A-Za-z._-]{10,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();

  const jsonStart = rawMsg.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(rawMsg.slice(jsonStart)) as {
        error?: {
          code?: number;
          message?: string;
          status?: string;
          details?: Array<{ reason?: string; metadata?: Record<string, string> }>;
        };
      };
      const rpcErr = parsed?.error;
      if (rpcErr) {
        const rpcCode = rpcErr.code || status;
        const rpcStatus = rpcErr.status || '';
        const rpcReason = rpcErr.details?.find((d) => d.reason)?.reason || '';
        const rpcMsg = (rpcErr.message || '').trim();
        const parts = [
          rpcCode ? `HTTP ${rpcCode}` : '',
          rpcStatus,
          rpcReason,
          rpcMsg,
        ].filter(Boolean);
        if (parts.length > 0) return parts.join(' · ').slice(0, 360);
      }
    } catch {
      // fall through
    }
  }

  const shortMsg = rawMsg.slice(0, 360);
  if (status && shortMsg) return `HTTP ${status}: ${shortMsg}`;
  if (status) return `HTTP ${status}`;
  return shortMsg;
}

function isGeminiAuthFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(e.status ?? e.code ?? 0);
  const msg = String(e.message || '');
  return (
    status === 401 ||
    status === 403 ||
    msg.includes('API key not valid') ||
    msg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('PERMISSION_DENIED')
  );
}

function isGeminiQuotaExceeded(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(e.status ?? e.code ?? 0);
  const msg = String(e.message || '').toLowerCase();
  return (
    status === 429 ||
    msg.includes('resource_exhausted') ||
    msg.includes('exceeded your current quota') ||
    msg.includes('quota')
  );
}

function isGeminiTransientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(e.status ?? e.code ?? 0);
  const msg = String(e.message || '').toLowerCase();
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('try again later') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout')
  );
}

const MODEL_COOLDOWN_MS = 15 * 60 * 1000;
const modelCooldownUntil = new Map<string, number>();

function isGeminiCapacityError(err: unknown): boolean {
  return isGeminiTransientError(err) || isGeminiQuotaExceeded(err);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runGeminiWithRetryAndFallback<T>(
  primaryModel: string,
  invoke: (model: string) => Promise<T>
): Promise<T> {
  const now = Date.now();
  const fallbackModel = 'gemini-3.1-flash-lite';
  const primaryInCooldown =
    primaryModel !== fallbackModel &&
    (modelCooldownUntil.get(primaryModel) ?? 0) > now;

  const attempts: Array<{ model: string; delayBeforeMs: number }> = primaryInCooldown
    ? [
        { model: fallbackModel, delayBeforeMs: 0 },
        { model: fallbackModel, delayBeforeMs: 250 },
      ]
    : primaryModel !== fallbackModel
      ? [
          { model: primaryModel, delayBeforeMs: 0 },
          { model: fallbackModel, delayBeforeMs: 200 },
          { model: fallbackModel, delayBeforeMs: 400 },
        ]
      : [
          { model: primaryModel, delayBeforeMs: 0 },
          { model: primaryModel, delayBeforeMs: 400 },
        ];

  let lastErr: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const { model, delayBeforeMs } = attempts[i];
    if (delayBeforeMs > 0) {
      await sleepMs(delayBeforeMs);
    }
    try {
      const result = await invoke(model);
      if (model === primaryModel && primaryInCooldown) {
        modelCooldownUntil.delete(primaryModel);
      }
      return result;
    } catch (err) {
      if (isGeminiAuthFailure(err)) {
        const detail = sanitizeGeminiErrorDetail(err);
        throw new GeminiAuthError(
          `Gemini API authentication failed (check GEMINI_API_KEY and Generative Language API status in Settings > Secrets).${detail ? ` Upstream: ${detail}` : ''}`
        );
      }
      lastErr = err;
      if (isGeminiCapacityError(err)) {
        modelCooldownUntil.set(model, Date.now() + MODEL_COOLDOWN_MS);
      }
      if (isGeminiQuotaExceeded(err)) {
        const nextUnusedModel = attempts.slice(i + 1).find((a) => a.model !== model);
        const msgLower = String((err as { message?: unknown })?.message || '').toLowerCase();
        if (!nextUnusedModel || msgLower.includes('exceeded your current quota')) {
          throw new GeminiQuotaError(
            'Gemini API rate limit or quota reached (429 RESOURCE_EXHAUSTED). Wait a minute before retrying, or check your Gemini API quota and billing details in Google AI Studio.'
          );
        }
        continue;
      }
      if (!isGeminiTransientError(err) || i === attempts.length - 1) {
        throw err;
      }
    }
  }
  throw lastErr;
}

async function generateGeminiContentWithGuardrails(
  params: Parameters<GoogleGenAI['models']['generateContent']>[0]
) {
  const apiKey = getValidatedGeminiApiKey();
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const primaryModel = typeof params.model === 'string' ? params.model : 'gemini-4-hydrogen';
  return runGeminiWithRetryAndFallback(primaryModel, (model) =>
    ai.models.generateContent({ ...params, model })
  );
}

async function summarizeDeltasWithGemini(deltas: RawDeltaCandidate[]): Promise<
  Array<{
    sourceKey: string;
    category: string;
    severity: DeltaSeverity;
    title: string;
    summary: string;
  }>
> {
  const response = await generateGeminiContentWithGuardrails({
    model: 'gemini-4-hydrogen',
    contents: JSON.stringify(
      deltas.map((d) => ({
        sourceKey: d.sourceKey,
        sourceTable: d.sourceTable,
        sourceId: d.sourceId,
        changedAt: d.changedAt,
        data: d.excerpt,
      }))
    ),
    config: {
      systemInstruction: [
        'You are the TRISTELLAR IT DEPT. CMMS Operations Monitor.',
        'Analyze ONLY the provided changed/new database delta records since the last sync.',
        'Return one concise structured alert object for EACH provided input record using its exact sourceKey.',
        'Severity guidelines:',
        '- critical: DOWN/RETIRED critical equipment, out-of-stock urgent spare parts, incident outages, or urgent helpdesk blockers.',
        '- warning: DEGRADED assets, pending maintenance overdue/attention, low stock parts, or follow-up needed.',
        '- info: normal Wi-Fi voucher check-ins, routine handover notes, completed PM tasks, or general IT chat updates.',
        'Keep titles under 80 characters and summaries actionable in 1-2 sentences.',
      ].join('\n'),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            sourceKey: { type: Type.STRING },
            category: { type: Type.STRING },
            severity: { type: Type.STRING, enum: ['critical', 'warning', 'info'] },
            title: { type: Type.STRING },
            summary: { type: Type.STRING },
          },
          required: ['sourceKey', 'category', 'severity', 'title', 'summary'],
        },
      },
    },
  });

  const rawText = (response.text || '').trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty delta summary response.');
  }

  const parsed = JSON.parse(rawText) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('Gemini returned unexpected non-array JSON for delta summaries.');
  }

  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const sevRaw = String(item.severity || 'info').toLowerCase();
      const severity: DeltaSeverity =
        sevRaw === 'critical' || sevRaw === 'warning' ? sevRaw : 'info';
      return {
        sourceKey: String(item.sourceKey || '').trim(),
        category: String(item.category || 'Operations').trim().slice(0, 60) || 'Operations',
        severity,
        title: String(item.title || 'CMMS Update Detected').trim().slice(0, 140),
        summary: String(item.summary || '').trim().slice(0, 600),
      };
    })
    .filter((item) => Boolean(item.sourceKey && item.summary));
}

// ---------- Agent Chat Context & Tools ----------

const AGENT_PERSONAS: Record<
  AgentChatId,
  { name: string; role: string; guidance: string }
> = {
  all: {
    name: 'CMMS Operations Coordinator',
    role: 'Cross-Station Telemetry & IT Operations Lead',
    guidance:
      'Provide unified answers spanning assets, preventive maintenance, helpdesk tickets, spare parts, Ruijie Wi-Fi vouchers, team handover notes, and active delta alerts.',
  },
  'assets-fleet': {
    name: 'Asset & Fleet Agent',
    role: 'Hardware Registry & CMMS Snapshot Specialist',
    guidance:
      'Focus on hardware asset inventory, branch distribution, operational statuses (OPERATIONAL, MAINTENANCE, DEGRADED, DOWN, RETIRED), conditions, and assigned custodians.',
  },
  'preventive-maint': {
    name: 'Preventive Maint. Agent',
    role: 'Quarterly PM & Condition Audits Specialist',
    guidance:
      'Focus on preventive maintenance work orders, Q1-Q4 completion progress, Pending vs Done counts, technician workloads, scheduled dates, and upcoming inspections.',
  },
  'helpdesk-triage': {
    name: 'Helpdesk Triage Agent',
    role: 'Branch Tickets & SLA Escalations Specialist',
    guidance:
      'Focus on helpdesk ticket volume, recurring categories, open/pending tickets, resolution trends, and branch escalation bottlenecks.',
  },
  'parts-disposal': {
    name: 'Parts & Disposal Agent',
    role: 'Urgent Spares & Asset Turnovers Specialist',
    guidance:
      'Focus on spare parts stock levels, zero-stock or urgent procurement requests, and disposal/keep asset decisions.',
  },
  'wifi-portal': {
    name: 'Wi-Fi Portal Agent',
    role: 'Ruijie Voucher Check-Ins & Authorized Devices Specialist',
    guidance:
      'Focus on Ruijie Wi-Fi voucher inventory (Available vs Used), employee device authorizations, and recent captive portal voucher registrations.',
  },
  'comms-handover': {
    name: 'Comms & Handover Agent',
    role: 'Team Chat, IT Notes & Remote Comms Directory Specialist',
    guidance:
      'Focus on recent IT shift handover notes, team chat highlights, AnyDesk IDs, and two-way radio channels.',
  },
};

function gatherAgentChatContextFromStores(
  stores: {
    cmms: CmmsStateStore;
    monitor: MonitorStore;
    team: TeamCollabStore;
    vouchers: VouchersStore;
  },
  agentId: AgentChatId
): Record<string, unknown> {
  const payload = stores.cmms.payload;
  const assets = payload.assets ?? [];
  const tasks = payload.maintenanceTasks ?? [];
  const parts = payload.spareParts ?? [];
  const disposalItems = payload.disposalItems ?? [];
  const vouchers = payload.wifiVouchers ?? [];
  const authDevices = payload.wifiAuthorizedDevices ?? [];
  const anydeskEntries = payload.anydeskEntries ?? [];
  const radioEntries = payload.radioEntries ?? [];
  const snapshotTickets = payload.helpdeskTickets ?? [];
  const helpdeskReports = payload.helpdeskReports ?? [];

  const branchCounts: Record<string, number> = {};
  const assetStatusCounts: Record<string, number> = {};
  const attentionAssets: Record<string, unknown>[] = [];
  for (const a of assets) {
    const branch = String(a.branchLocation || 'Unknown');
    const opStatus = String(a.operationalStatus || 'OPERATIONAL');
    branchCounts[branch] = (branchCounts[branch] || 0) + 1;
    assetStatusCounts[opStatus] = (assetStatusCounts[opStatus] || 0) + 1;
    if (opStatus !== 'OPERATIONAL' && attentionAssets.length < 25) {
      attentionAssets.push({
        assetCode: a.assetCode,
        equipmentName: a.equipmentName,
        branchLocation: a.branchLocation,
        operationalStatus: opStatus,
        condition: a.condition,
        assignedTo: a.assignedTo,
        lastMaintenanceDate: a.lastMaintenanceDate,
      });
    }
  }

  const pmByStatus: Record<string, number> = {};
  const pmByYearQuarter: Record<string, number> = {};
  const pendingPmList: Record<string, unknown>[] = [];
  for (const t of tasks) {
    const st = String(t.status || 'Pending');
    const yr = String(t.year || 'Unknown');
    const q = String(t.quarter || 'Q4');
    pmByStatus[st] = (pmByStatus[st] || 0) + 1;
    pmByYearQuarter[`${yr}-${q}-${st}`] = (pmByYearQuarter[`${yr}-${q}-${st}`] || 0) + 1;
    if (st === 'Pending' && pendingPmList.length < 25) {
      pendingPmList.push({
        seqNumber: t.seqNumber,
        assetCode: t.assetCode,
        equipmentName: t.equipmentName,
        branchLocation: t.branchLocation,
        quarter: q,
        year: t.year,
        scheduledDate: t.scheduledDate,
        technician: t.technician,
      });
    }
  }

  const urgentPartsList = parts
    .filter((p) => Boolean(p.isUrgent) || Number(p.stockLeft ?? 0) <= 2)
    .slice(0, 20)
    .map((p) => ({
      item: p.item,
      type: p.type,
      stockLeft: p.stockLeft,
      isUrgent: Boolean(p.isUrgent),
      notes: p.notes,
    }));

  const helpdeskCategoryCounts: Record<string, number> = {};
  for (const t of snapshotTickets) {
    const cat = String(t.category || 'General');
    helpdeskCategoryCounts[cat] = (helpdeskCategoryCounts[cat] || 0) + 1;
  }

  const availableVouchers = vouchers.filter((v) => String(v.status || '') === 'Available').length;
  const usedVouchers = vouchers.filter((v) => String(v.status || '') === 'Used').length;

  const baseContext: Record<string, unknown> = {
    snapshotUpdatedAt: stores.cmms.updatedAt,
    overviewCounts: {
      totalAssets: assets.length,
      assetStatusCounts,
      branchCounts,
      totalPmTasks: tasks.length,
      pmByStatus,
      totalSpareParts: parts.length,
      urgentOrLowStockParts: urgentPartsList.length,
      totalDisposalItems: disposalItems.length,
      totalSnapshotTickets: snapshotTickets.length,
      wifiVouchersAvailable: availableVouchers,
      wifiVouchersUsed: usedVouchers,
      wifiAuthorizedDevices: authDevices.length,
      anydeskCount: anydeskEntries.length,
      radioCount: radioEntries.length,
    },
    recentDeltaAlerts: stores.monitor.deltas.slice(0, 20).map((d) => ({
      sourceTable: d.sourceTable,
      category: d.category,
      severity: d.severity,
      title: d.title,
      summary: d.summary,
      status: d.status,
      detectedAt: d.detectedAt,
    })),
  };

  if (agentId === 'all' || agentId === 'assets-fleet') {
    baseContext.assetsNeedingAttention = attentionAssets;
    baseContext.sampleAssets = assets.slice(0, 15).map((a) => ({
      assetCode: a.assetCode,
      equipmentName: a.equipmentName,
      category: a.category,
      branchLocation: a.branchLocation,
      operationalStatus: a.operationalStatus,
      assignedTo: a.assignedTo,
    }));
  }

  if (agentId === 'all' || agentId === 'preventive-maint') {
    baseContext.pmByYearQuarter = pmByYearQuarter;
    baseContext.pendingPmWorkOrders = pendingPmList;
  }

  if (agentId === 'all' || agentId === 'helpdesk-triage') {
    baseContext.helpdeskCategoryCounts = helpdeskCategoryCounts;
    baseContext.recentSnapshotTickets = snapshotTickets.slice(0, 15).map((t) => ({
      ticketNo: t.ticketNo,
      date: t.date,
      branchLocation: t.branchLocation,
      description: t.description,
      category: t.category,
      attendedBy: t.attendedBy,
      status: t.status,
    }));
    baseContext.helpdeskAnnualReports = helpdeskReports.map((r) => ({
      year: r.year,
      monthsCount: Array.isArray(r.months) ? r.months.length : 0,
      personnels: r.personnels,
    }));
  }

  if (agentId === 'all' || agentId === 'parts-disposal') {
    baseContext.urgentAndLowStockParts = urgentPartsList;
    baseContext.disposalItems = disposalItems.slice(0, 15).map((d) => ({
      model: d.model,
      brand: d.brand,
      status: d.status,
      fromBranch: d.fromBranch,
      equipmentType: d.equipmentType,
    }));
  }

  if (agentId === 'all' || agentId === 'wifi-portal') {
    baseContext.recentPortalVoucherSubmissions = stores.vouchers.submissions.slice(0, 12);
    baseContext.sampleAvailableVouchers = vouchers
      .filter((v) => String(v.status || '') === 'Available')
      .slice(0, 8)
      .map((v) => ({
        voucherCode: v.voucherCode,
        deviceType: v.deviceType,
      }));
  }

  if (agentId === 'all' || agentId === 'comms-handover') {
    baseContext.teamHandoverNotes = stores.team.notes.slice(0, 12);
    baseContext.recentTeamMessages = stores.team.messages.slice(-12);
    baseContext.sampleAnydesk = anydeskEntries.slice(0, 10);
    baseContext.sampleRadio = radioEntries.slice(0, 10);
  }

  return baseContext;
}

const AGENT_READ_TOOLS: FunctionDeclaration[] = [
  {
    name: 'search_pm_tasks',
    description:
      'Search and list Preventive Maintenance work orders from the live CMMS database by year, quarter, status, branch, sequence prefix, or keyword.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        year: { type: Type.NUMBER, description: 'Filter by PM year (e.g. 2026, 2030).' },
        quarter: { type: Type.STRING, description: 'Filter by quarter: Q1, Q2, Q3, or Q4.' },
        status: { type: Type.STRING, description: 'Filter by status: Pending or Done.' },
        branchLocation: { type: Type.STRING, description: 'Filter by branch name.' },
        seqPrefix: {
          type: Type.STRING,
          description: 'Filter by sequence number prefix (e.g. 20304TH).',
        },
        query: {
          type: Type.STRING,
          description: 'Keyword matching seqNumber, assetCode, equipmentName, or technician.',
        },
        limit: { type: Type.NUMBER, description: 'Maximum rows to return (default 60).' },
      },
    },
  },
  {
    name: 'search_assets',
    description:
      'Search hardware assets in the live CMMS registry by keyword, branch, operational status, or category.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Keyword matching assetCode, equipmentName, serialNumber, or assignedTo.',
        },
        branchLocation: { type: Type.STRING, description: 'Filter by branch.' },
        operationalStatus: {
          type: Type.STRING,
          description: 'OPERATIONAL, DEGRADED, DOWN, MAINTENANCE, or RETIRED.',
        },
        category: { type: Type.STRING, description: 'Computer, Printer, or Peripherals.' },
        limit: { type: Type.NUMBER, description: 'Maximum rows to return (default 40).' },
      },
    },
  },
  {
    name: 'search_spare_parts',
    description:
      'Search spare parts inventory by keyword, urgent flag, or low stock.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Keyword matching part item, type, or description.' },
        isUrgent: { type: Type.BOOLEAN, description: 'Only return urgent spare parts if true.' },
        lowStockOnly: {
          type: Type.BOOLEAN,
          description: 'Only return parts with stockLeft <= 2 if true.',
        },
        limit: { type: Type.NUMBER, description: 'Maximum rows to return (default 40).' },
      },
    },
  },
  {
    name: 'inspect_cmms_health',
    description:
      'Analyze CMMS database, background monitor state errors, orphaned PM links, date typos, and asset maintenance sync gaps without modifying records.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

const AGENT_WRITE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'delete_pm_tasks',
    description:
      'Delete specific Preventive Maintenance work orders from the live CMMS database. Requires seqNumbers, taskIds, or an explicit year filter.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        seqNumbers: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Exact PM work order sequence numbers to delete (e.g. ["20304TH-01", "20304TH-02"]).',
        },
        taskIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Exact task IDs to delete.',
        },
        year: {
          type: Type.NUMBER,
          description: 'Optional year filter when deleting tasks for a specific year.',
        },
        quarter: {
          type: Type.STRING,
          description: 'Optional quarter filter (Q1, Q2, Q3, Q4).',
        },
        status: {
          type: Type.STRING,
          description: 'Optional status filter (Pending or Done).',
        },
      },
    },
  },
  {
    name: 'update_pm_tasks',
    description:
      'Update status, scheduledDate, actualDate, technician, or remarks on specified PM work orders.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        seqNumbers: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Exact PM sequence numbers to update (e.g. ["20264TH-01"]).',
        },
        taskIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Exact task IDs to update.',
        },
        status: { type: Type.STRING, description: 'New status: Pending or Done.' },
        scheduledDate: { type: Type.STRING, description: 'YYYY-MM-DD scheduled date.' },
        actualDate: { type: Type.STRING, description: 'YYYY-MM-DD completion date.' },
        technician: { type: Type.STRING, description: 'Technician name: Mac, Francis, or Vhon.' },
        remarks: { type: Type.STRING, description: 'Optional updated remarks.' },
      },
    },
  },
  {
    name: 'update_asset',
    description:
      'Update operationalStatus, condition, assignedTo, lastMaintenanceDate, or notes for a specific CMMS asset.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        assetCode: { type: Type.STRING, description: 'Exact assetCode (e.g. TRIS-PC-001).' },
        assetId: { type: Type.STRING, description: 'Exact asset id.' },
        operationalStatus: {
          type: Type.STRING,
          description: 'OPERATIONAL, DEGRADED, DOWN, MAINTENANCE, or RETIRED.',
        },
        condition: { type: Type.STRING, description: 'GOOD, FAIR, POOR, or BAD.' },
        assignedTo: { type: Type.STRING, description: 'Assigned custodian name.' },
        lastMaintenanceDate: { type: Type.STRING, description: 'YYYY-MM-DD date.' },
        notes: { type: Type.STRING, description: 'Updated asset notes.' },
      },
    },
  },
  {
    name: 'update_spare_part',
    description:
      'Update stockLeft, requestQuantity, isUrgent, or notes for a spare part in CMMS.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partId: { type: Type.STRING, description: 'Exact spare part id.' },
        item: { type: Type.STRING, description: 'Spare part item name to match.' },
        stockLeft: { type: Type.NUMBER, description: 'New stock count on hand.' },
        requestQuantity: { type: Type.NUMBER, description: 'New requested quantity.' },
        isUrgent: { type: Type.BOOLEAN, description: 'Mark urgent true/false.' },
        notes: { type: Type.STRING, description: 'Updated notes.' },
      },
    },
  },
  {
    name: 'create_it_note',
    description:
      'Create a new IT team handover, incident, maintenance, or runbook note.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Concise note title.' },
        content: { type: Type.STRING, description: 'Detailed note body.' },
        category: {
          type: Type.STRING,
          description: 'Handover, Runbook, Incident, Maintenance, or Config.',
        },
        branchLocation: { type: Type.STRING, description: 'Branch name or All Branches.' },
        pinned: { type: Type.BOOLEAN, description: 'Pin note to top if true.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'update_delta_alerts',
    description:
      'Acknowledge or resolve unacknowledged CMMS delta monitor alerts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING, description: 'acknowledged or resolved.' },
        severity: { type: Type.STRING, description: 'Optional severity filter: critical, warning, info.' },
        category: { type: Type.STRING, description: 'Optional category filter.' },
        allUnacknowledged: {
          type: Type.BOOLEAN,
          description: 'Set true to update all matching unacknowledged alerts.',
        },
      },
      required: ['status'],
    },
  },
  {
    name: 'diagnose_and_repair_cmms',
    description:
      'Analyze and automatically repair CMMS data & sync errors: relink orphaned PM tasks to assets, fix missing PM year/quarter or 20226 date typos, sync asset lastMaintenanceDate from Done PM logs, and clear stuck monitor error flags.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        focus: {
          type: Type.STRING,
          description: 'Optional area to repair: all, pm, assets, helpdesk, or monitor.',
        },
      },
    },
  },
];

async function executeAgentTool(params: {
  stores: {
    cmms: CmmsStateStore;
    monitor: MonitorStore;
    team: TeamCollabStore;
  };
  onCmmsMutated: () => void;
  onNoteCreated: (note: ItNote) => void;
  onDeltasUpdated: (deltas: CmmsDelta[]) => void;
  onMonitorStateUpdated: () => void;
  operatorName: string;
  allowWriteActions: boolean;
  toolName: string;
  args: Record<string, unknown>;
  executedActions: AgentExecutedAction[];
}): Promise<Record<string, unknown>> {
  const {
    stores,
    onCmmsMutated,
    onNoteCreated,
    onDeltasUpdated,
    onMonitorStateUpdated,
    operatorName,
    allowWriteActions,
    toolName,
    args,
    executedActions,
  } = params;

  const writeToolNames = new Set([
    'delete_pm_tasks',
    'update_pm_tasks',
    'update_asset',
    'update_spare_part',
    'create_it_note',
    'update_delta_alerts',
    'diagnose_and_repair_cmms',
  ]);
  if (writeToolNames.has(toolName) && !allowWriteActions) {
    return {
      ok: false,
      error:
        'Write authorization is currently turned off (Read-Only mode). Ask the operator to enable Authorize Edits in the chat header.',
    };
  }

  const persistCmmsMutation = () => {
    const nowIso = new Date().toISOString();
    stores.cmms.updatedAt = nowIso;
    stores.cmms.updatedBy = operatorName;
    stores.cmms.payload.updatedAt = nowIso;
    onCmmsMutated();
  };

  if (toolName === 'search_pm_tasks') {
    const tasks = stores.cmms.payload.maintenanceTasks ?? [];
    const yearFilter = args.year !== undefined ? Number(args.year) : null;
    const quarterFilter =
      typeof args.quarter === 'string' ? args.quarter.trim().toUpperCase() : '';
    const statusFilter =
      typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
    const branchFilter =
      typeof args.branchLocation === 'string'
        ? args.branchLocation.trim().toLowerCase()
        : '';
    const seqPrefix =
      typeof args.seqPrefix === 'string' ? args.seqPrefix.trim().toUpperCase() : '';
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const limit = Math.min(100, Math.max(1, Number(args.limit) || 60));

    const matched = tasks.filter((t) => {
      if (yearFilter !== null && Number.isFinite(yearFilter) && Number(t.year) !== yearFilter) {
        return false;
      }
      if (quarterFilter && String(t.quarter || '').toUpperCase() !== quarterFilter) {
        return false;
      }
      if (statusFilter && String(t.status || '').toLowerCase() !== statusFilter) {
        return false;
      }
      if (
        branchFilter &&
        !String(t.branchLocation || '').toLowerCase().includes(branchFilter)
      ) {
        return false;
      }
      if (
        seqPrefix &&
        !String(t.seqNumber || '').toUpperCase().startsWith(seqPrefix)
      ) {
        return false;
      }
      if (query) {
        const hay = [
          t.seqNumber,
          t.assetCode,
          t.equipmentName,
          t.branchLocation,
          t.technician,
          t.remarks,
        ]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return {
      totalMatching: matched.length,
      tasks: matched.slice(0, limit).map((t) => ({
        id: t.id,
        seqNumber: t.seqNumber,
        assetCode: t.assetCode,
        equipmentName: t.equipmentName,
        branchLocation: t.branchLocation,
        year: t.year,
        quarter: t.quarter,
        status: t.status,
        scheduledDate: t.scheduledDate,
        actualDate: t.actualDate,
        technician: t.technician,
      })),
    };
  }

  if (toolName === 'search_assets') {
    const assets = stores.cmms.payload.assets ?? [];
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const branch =
      typeof args.branchLocation === 'string'
        ? args.branchLocation.trim().toLowerCase()
        : '';
    const opStatus =
      typeof args.operationalStatus === 'string'
        ? args.operationalStatus.trim().toUpperCase()
        : '';
    const category =
      typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
    const limit = Math.min(80, Math.max(1, Number(args.limit) || 40));

    const matched = assets.filter((a) => {
      if (branch && !String(a.branchLocation || '').toLowerCase().includes(branch)) {
        return false;
      }
      if (opStatus && String(a.operationalStatus || '').toUpperCase() !== opStatus) {
        return false;
      }
      if (category && String(a.category || '').toLowerCase() !== category) {
        return false;
      }
      if (query) {
        const hay = [
          a.assetCode,
          a.equipmentName,
          a.serialNumber,
          a.assignedTo,
          a.brand,
          a.model,
        ]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return {
      totalMatching: matched.length,
      assets: matched.slice(0, limit).map((a) => ({
        id: a.id,
        assetCode: a.assetCode,
        equipmentName: a.equipmentName,
        category: a.category,
        branchLocation: a.branchLocation,
        operationalStatus: a.operationalStatus,
        condition: a.condition,
        assignedTo: a.assignedTo,
        lastMaintenanceDate: a.lastMaintenanceDate,
      })),
    };
  }

  if (toolName === 'search_spare_parts') {
    const parts = stores.cmms.payload.spareParts ?? [];
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const isUrgent = args.isUrgent === true;
    const lowStockOnly = args.lowStockOnly === true;
    const limit = Math.min(80, Math.max(1, Number(args.limit) || 40));

    const matched = parts.filter((p) => {
      if (isUrgent && !p.isUrgent) return false;
      if (lowStockOnly && Number(p.stockLeft ?? 0) > 2) return false;
      if (query) {
        const hay = [p.item, p.type, p.description, p.notes]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return {
      totalMatching: matched.length,
      parts: matched.slice(0, limit).map((p) => ({
        id: p.id,
        item: p.item,
        type: p.type,
        stockLeft: p.stockLeft,
        requestQuantity: p.requestQuantity,
        isUrgent: Boolean(p.isUrgent),
        notes: p.notes,
      })),
    };
  }

  if (toolName === 'delete_pm_tasks') {
    const seqList = Array.isArray(args.seqNumbers)
      ? args.seqNumbers.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
      : [];
    const idList = Array.isArray(args.taskIds)
      ? args.taskIds.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const yearFilter = args.year !== undefined ? Number(args.year) : null;
    const quarterFilter =
      typeof args.quarter === 'string' ? args.quarter.trim().toUpperCase() : '';
    const statusFilter =
      typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';

    const hasExplicitTarget =
      seqList.length > 0 ||
      idList.length > 0 ||
      (yearFilter !== null && Number.isFinite(yearFilter));

    if (!hasExplicitTarget) {
      return {
        ok: false,
        error:
          'Specify seqNumbers, taskIds, or a target year before deleting PM work orders.',
      };
    }

    const seqSet = new Set(seqList);
    const idSet = new Set(idList);
    const tasks = stores.cmms.payload.maintenanceTasks ?? [];

    const deletedLabels: string[] = [];
    const remainingTasks = tasks.filter((t) => {
      const seq = String(t.seqNumber || '').trim().toUpperCase();
      const id = String(t.id || '').trim();
      const matchesExplicitId =
        (seqSet.size > 0 && seqSet.has(seq)) || (idSet.size > 0 && idSet.has(id));

      let shouldDelete = false;
      if (seqSet.size > 0 || idSet.size > 0) {
        shouldDelete = matchesExplicitId;
      } else if (yearFilter !== null && Number.isFinite(yearFilter)) {
        shouldDelete = Number(t.year) === yearFilter;
      }

      if (shouldDelete && yearFilter !== null && Number.isFinite(yearFilter)) {
        if (Number(t.year) !== yearFilter) shouldDelete = false;
      }
      if (shouldDelete && quarterFilter) {
        if (String(t.quarter || '').toUpperCase() !== quarterFilter) shouldDelete = false;
      }
      if (shouldDelete && statusFilter) {
        if (String(t.status || '').toLowerCase() !== statusFilter) shouldDelete = false;
      }

      if (shouldDelete) {
        deletedLabels.push(String(t.seqNumber || t.assetCode || t.id));
        return false;
      }
      return true;
    });

    if (deletedLabels.length === 0) {
      const sampleSeqs = tasks
        .slice(0, 10)
        .map((t) => String(t.seqNumber || t.assetCode || ''))
        .filter(Boolean);
      return {
        ok: false,
        deletedCount: 0,
        deletedSeqNumbers: [],
        error: 'No matching PM work orders were found to delete.',
        diagnosticHint:
          'Call search_pm_tasks to inspect actual seqNumber, year, quarter, or task id values before retrying delete_pm_tasks.',
        sampleSeqNumbers: sampleSeqs,
      };
    }

    stores.cmms.payload.maintenanceTasks = remainingTasks;
    persistCmmsMutation();
    executedActions.push({
      tool: 'delete_pm_tasks',
      summary: `Deleted ${deletedLabels.length} PM work order(s)`,
      affectedCount: deletedLabels.length,
      items: deletedLabels.slice(0, 12),
    });

    return {
      ok: true,
      deletedCount: deletedLabels.length,
      deletedSeqNumbers: deletedLabels,
      remainingTasksCount: remainingTasks.length,
    };
  }

  if (toolName === 'update_pm_tasks') {
    const seqSet = new Set(
      Array.isArray(args.seqNumbers)
        ? args.seqNumbers.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
        : []
    );
    const idSet = new Set(
      Array.isArray(args.taskIds)
        ? args.taskIds.map((s) => String(s || '').trim()).filter(Boolean)
        : []
    );
    if (seqSet.size === 0 && idSet.size === 0) {
      return {
        ok: false,
        error: 'Provide seqNumbers or taskIds to update PM work orders.',
      };
    }

    const nextStatus =
      args.status === 'Done' || args.status === 'Pending' ? args.status : undefined;
    const nextScheduledDate =
      typeof args.scheduledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.scheduledDate.trim())
        ? args.scheduledDate.trim()
        : undefined;
    const nextActualDate =
      typeof args.actualDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.actualDate.trim())
        ? args.actualDate.trim()
        : undefined;
    const nextTechnician =
      args.technician === 'Mac' || args.technician === 'Francis' || args.technician === 'Vhon'
        ? args.technician
        : undefined;
    const nextRemarks = typeof args.remarks === 'string' ? args.remarks.trim() : undefined;

    const tasks = stores.cmms.payload.maintenanceTasks ?? [];
    const todayIso = new Date().toISOString().slice(0, 10);
    const updatedLabels: string[] = [];

    const nextTasks = tasks.map((t) => {
      const seq = String(t.seqNumber || '').trim().toUpperCase();
      const id = String(t.id || '').trim();
      if (!seqSet.has(seq) && !idSet.has(id)) return t;

      const updated = { ...t };
      if (nextStatus !== undefined) {
        updated.status = nextStatus;
        if (nextStatus === 'Done' && !nextActualDate && !updated.actualDate) {
          updated.actualDate = todayIso;
        } else if (nextStatus === 'Pending' && nextActualDate === undefined) {
          updated.actualDate = '';
        }
      }
      if (nextScheduledDate !== undefined) updated.scheduledDate = nextScheduledDate;
      if (nextActualDate !== undefined) updated.actualDate = nextActualDate;
      if (nextTechnician !== undefined) updated.technician = nextTechnician;
      if (nextRemarks !== undefined) updated.remarks = nextRemarks;
      updatedLabels.push(String(t.seqNumber || t.assetCode || t.id));
      return updated;
    });

    if (updatedLabels.length === 0) {
      const sampleSeqs = tasks
        .slice(0, 10)
        .map((t) => String(t.seqNumber || t.assetCode || ''))
        .filter(Boolean);
      return {
        ok: false,
        updatedCount: 0,
        error: 'No matching PM work orders found.',
        diagnosticHint:
          'Call search_pm_tasks to verify exact seqNumbers or taskIds and retry update_pm_tasks.',
        sampleSeqNumbers: sampleSeqs,
      };
    }

    stores.cmms.payload.maintenanceTasks = nextTasks;
    persistCmmsMutation();
    executedActions.push({
      tool: 'update_pm_tasks',
      summary: `Updated ${updatedLabels.length} PM work order(s)`,
      affectedCount: updatedLabels.length,
      items: updatedLabels.slice(0, 12),
    });

    return {
      ok: true,
      updatedCount: updatedLabels.length,
      updatedSeqNumbers: updatedLabels,
    };
  }

  if (toolName === 'update_asset') {
    const assetCode =
      typeof args.assetCode === 'string' ? args.assetCode.trim().toUpperCase() : '';
    const assetId = typeof args.assetId === 'string' ? args.assetId.trim() : '';
    if (!assetCode && !assetId) {
      return { ok: false, error: 'Provide assetCode or assetId to update an asset.' };
    }

    const assets = stores.cmms.payload.assets ?? [];
    let matchedAssetLabel = '';

    const validStatuses = new Set(['OPERATIONAL', 'DEGRADED', 'DOWN', 'MAINTENANCE', 'RETIRED']);
    const validConditions = new Set(['GOOD', 'FAIR', 'POOR', 'BAD']);

    const nextAssets = assets.map((a) => {
      const code = String(a.assetCode || '').trim().toUpperCase();
      const id = String(a.id || '').trim();
      if ((assetCode && code === assetCode) || (assetId && id === assetId)) {
        const updated = { ...a };
        if (
          typeof args.operationalStatus === 'string' &&
          validStatuses.has(args.operationalStatus.trim().toUpperCase())
        ) {
          updated.operationalStatus = args.operationalStatus.trim().toUpperCase() as typeof a.operationalStatus;
        }
        if (
          typeof args.condition === 'string' &&
          validConditions.has(args.condition.trim().toUpperCase())
        ) {
          updated.condition = args.condition.trim().toUpperCase() as typeof a.condition;
        }
        if (typeof args.assignedTo === 'string') {
          updated.assignedTo = args.assignedTo.trim();
        }
        if (typeof args.lastMaintenanceDate === 'string') {
          updated.lastMaintenanceDate = args.lastMaintenanceDate.trim();
        }
        if (typeof args.notes === 'string') {
          updated.notes = args.notes.trim();
        }
        matchedAssetLabel = String(updated.assetCode || updated.equipmentName || updated.id);
        return updated;
      }
      return a;
    });

    if (!matchedAssetLabel) {
      const closestAssets = assets
        .filter((a) => {
          const hay = `${String(a.assetCode || '')} ${String(a.equipmentName || '')}`.toLowerCase();
          return assetCode ? hay.includes(assetCode.toLowerCase().slice(0, 4)) : false;
        })
        .slice(0, 6)
        .map((a) => ({ id: a.id, assetCode: a.assetCode, equipmentName: a.equipmentName }));
      return {
        ok: false,
        error: 'Matching asset not found.',
        diagnosticHint:
          'Call search_assets to find the exact assetCode or assetId and retry update_asset.',
        closestAssets,
      };
    }

    stores.cmms.payload.assets = nextAssets;
    persistCmmsMutation();
    executedActions.push({
      tool: 'update_asset',
      summary: `Updated asset ${matchedAssetLabel}`,
      affectedCount: 1,
      items: [matchedAssetLabel],
    });
    return { ok: true, updatedAsset: matchedAssetLabel };
  }

  if (toolName === 'update_spare_part') {
    const partId = typeof args.partId === 'string' ? args.partId.trim() : '';
    const itemName = typeof args.item === 'string' ? args.item.trim().toLowerCase() : '';
    if (!partId && !itemName) {
      return { ok: false, error: 'Provide partId or item name to update a spare part.' };
    }

    const parts = stores.cmms.payload.spareParts ?? [];
    let updatedItemLabel = '';

    const nextParts = parts.map((p) => {
      if (updatedItemLabel) return p;
      const id = String(p.id || '').trim();
      const name = String(p.item || '').trim().toLowerCase();
      const matches =
        (partId && id === partId) ||
        (itemName && (name === itemName || name.includes(itemName)));
      if (!matches) return p;

      const updated = { ...p };
      if (args.stockLeft !== undefined && Number.isFinite(Number(args.stockLeft))) {
        updated.stockLeft = Math.max(0, Number(args.stockLeft));
      }
      if (args.requestQuantity !== undefined && Number.isFinite(Number(args.requestQuantity))) {
        updated.requestQuantity = Math.max(0, Number(args.requestQuantity));
      }
      if (typeof args.isUrgent === 'boolean') {
        updated.isUrgent = args.isUrgent;
      }
      if (typeof args.notes === 'string') {
        updated.notes = args.notes.trim();
      }
      updatedItemLabel = String(updated.item || updated.id);
      return updated;
    });

    if (!updatedItemLabel) {
      const sampleParts = parts.slice(0, 8).map((p) => ({ id: p.id, item: p.item }));
      return {
        ok: false,
        error: 'Matching spare part not found.',
        diagnosticHint:
          'Call search_spare_parts to get the exact partId or item name and retry update_spare_part.',
        sampleParts,
      };
    }

    stores.cmms.payload.spareParts = nextParts;
    persistCmmsMutation();
    executedActions.push({
      tool: 'update_spare_part',
      summary: `Updated spare part ${updatedItemLabel}`,
      affectedCount: 1,
      items: [updatedItemLabel],
    });
    return { ok: true, updatedPart: updatedItemLabel };
  }

  if (toolName === 'create_it_note') {
    const title = typeof args.title === 'string' ? args.title.trim().slice(0, 140) : '';
    const content = typeof args.content === 'string' ? args.content.trim().slice(0, 4000) : '';
    if (!title || !content) {
      return { ok: false, error: 'Both title and content are required to create an IT note.' };
    }
    const category = VALID_NOTE_CATEGORIES.has(args.category as NoteCategory)
      ? (args.category as NoteCategory)
      : 'Handover';
    const branchLocation =
      typeof args.branchLocation === 'string' && args.branchLocation.trim()
        ? args.branchLocation.trim()
        : 'All Branches';
    const pinned = args.pinned === true;
    const nowIso = new Date().toISOString();
    const noteId = `note-agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const createdNote: ItNote = {
      id: noteId,
      title,
      content,
      category,
      branchLocation,
      author: operatorName || 'IT Operator',
      pinned,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    stores.team.notes = [createdNote, ...stores.team.notes];
    onNoteCreated(createdNote);

    executedActions.push({
      tool: 'create_it_note',
      summary: `Created ${category} note "${title}"`,
      affectedCount: 1,
      items: [title],
    });
    return { ok: true, id: noteId, title, category, branchLocation };
  }

  if (toolName === 'update_delta_alerts') {
    const targetStatus: DeltaStatus =
      args.status === 'resolved' ? 'resolved' : 'acknowledged';
    const severityFilter =
      typeof args.severity === 'string' ? args.severity.trim().toLowerCase() : '';
    const categoryFilter =
      typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';

    const nowIso = new Date().toISOString();
    const updatedDeltas: CmmsDelta[] = [];

    stores.monitor.deltas = stores.monitor.deltas.map((d) => {
      if (d.status !== 'unacknowledged') return d;
      if (severityFilter && d.severity.toLowerCase() !== severityFilter) return d;
      if (categoryFilter && !d.category.toLowerCase().includes(categoryFilter)) return d;

      const updated: CmmsDelta = {
        ...d,
        status: targetStatus,
        acknowledgedBy: operatorName || 'IT Operator',
        acknowledgedAt: nowIso,
        updatedAt: nowIso,
      };
      updatedDeltas.push(updated);
      return updated;
    });

    if (updatedDeltas.length === 0) {
      return { ok: true, updatedCount: 0, message: 'No matching unacknowledged alerts found.' };
    }

    onDeltasUpdated(updatedDeltas);

    executedActions.push({
      tool: 'update_delta_alerts',
      summary: `Marked ${updatedDeltas.length} delta alert(s) as ${targetStatus}`,
      affectedCount: updatedDeltas.length,
    });
    return { ok: true, updatedCount: updatedDeltas.length, status: targetStatus };
  }

  if (toolName === 'inspect_cmms_health' || toolName === 'diagnose_and_repair_cmms') {
    const isRepair = toolName === 'diagnose_and_repair_cmms';
    const focus = typeof args.focus === 'string' ? args.focus.trim().toLowerCase() : 'all';
    const assets = stores.cmms.payload.assets ?? [];
    const tasks = stores.cmms.payload.maintenanceTasks ?? [];
    const tickets = stores.cmms.payload.helpdeskTickets ?? [];

    const assetByCode = new Map<string, (typeof assets)[number]>();
    for (const a of assets) {
      if (a.assetCode) assetByCode.set(String(a.assetCode).trim().toUpperCase(), a);
    }

    const findings: string[] = [];
    const fixesApplied: string[] = [];
    let stateMutated = false;

    const deriveQuarter = (dateStr: string): 'Q1' | 'Q2' | 'Q3' | 'Q4' => {
      const m = Number(dateStr.split('-')[1]);
      if (!Number.isFinite(m) || m < 1 || m > 12) return 'Q4';
      if (m <= 3) return 'Q1';
      if (m <= 6) return 'Q2';
      if (m <= 9) return 'Q3';
      return 'Q4';
    };

    let relinkedTasks = 0;
    let normalizedPmMeta = 0;
    const latestDoneDateByAssetKey = new Map<string, string>();
    const nextTasks = tasks.map((t) => {
      const copy = { ...t };
      const code = String(copy.assetCode || '').trim().toUpperCase();
      const matchedAsset = assetByCode.get(code);
      if (matchedAsset && String(copy.assetId || '') !== String(matchedAsset.id || '')) {
        relinkedTasks += 1;
        if (isRepair) {
          copy.assetId = matchedAsset.id;
          stateMutated = true;
        }
      }

      const rawSched = String(copy.scheduledDate || '').replace(/\b20226\b/g, '2026');
      const rawActual = String(copy.actualDate || '').replace(/\b20226\b/g, '2026');
      if (
        rawSched !== String(copy.scheduledDate || '') ||
        rawActual !== String(copy.actualDate || '')
      ) {
        normalizedPmMeta += 1;
        if (isRepair) {
          copy.scheduledDate = rawSched;
          copy.actualDate = rawActual;
          stateMutated = true;
        }
      }

      const refDate = rawActual || rawSched;
      const derivedYear = Number(refDate.slice(0, 4));
      if (
        (!copy.year || Number(copy.year) < 1990) &&
        Number.isFinite(derivedYear) &&
        derivedYear > 1990
      ) {
        normalizedPmMeta += 1;
        if (isRepair) {
          copy.year = derivedYear;
          stateMutated = true;
        }
      }
      if (
        !['Q1', 'Q2', 'Q3', 'Q4'].includes(String(copy.quarter || '')) &&
        /^\d{4}-\d{2}-\d{2}$/.test(refDate)
      ) {
        normalizedPmMeta += 1;
        if (isRepair) {
          copy.quarter = deriveQuarter(refDate);
          stateMutated = true;
        }
      }

      if (copy.status === 'Done' && /^\d{4}-\d{2}-\d{2}$/.test(rawActual)) {
        const key = String(copy.assetId || code);
        const prev = latestDoneDateByAssetKey.get(key) || '';
        if (rawActual > prev) latestDoneDateByAssetKey.set(key, rawActual);
      }

      return copy;
    });

    if (relinkedTasks > 0) {
      findings.push(`${relinkedTasks} PM task(s) had outdated assetId references.`);
      if (isRepair && (focus === 'all' || focus === 'pm')) {
        fixesApplied.push(`Relinked ${relinkedTasks} PM task(s) to their matching asset IDs.`);
      }
    }
    if (normalizedPmMeta > 0) {
      findings.push(`${normalizedPmMeta} PM field(s) had missing year/quarter or malformed date.`);
      if (isRepair && (focus === 'all' || focus === 'pm')) {
        fixesApplied.push(`Normalized ${normalizedPmMeta} PM date/year/quarter metadata field(s).`);
      }
    }

    let syncedAssets = 0;
    const nextAssets = assets.map((a) => {
      const copy = { ...a };
      const keyById = String(copy.id || '');
      const keyByCode = String(copy.assetCode || '').trim().toUpperCase();
      const newestPm =
        latestDoneDateByAssetKey.get(keyById) ||
        latestDoneDateByAssetKey.get(keyByCode) ||
        '';
      const currentLast = String(copy.lastMaintenanceDate || '');
      if (newestPm && (!/^\d{4}-\d{2}-\d{2}$/.test(currentLast) || newestPm > currentLast)) {
        syncedAssets += 1;
        if (isRepair && (focus === 'all' || focus === 'assets')) {
          copy.lastMaintenanceDate = newestPm;
          stateMutated = true;
        }
      }
      if (!copy.operationalStatus) {
        syncedAssets += 1;
        if (isRepair && (focus === 'all' || focus === 'assets')) {
          copy.operationalStatus = 'OPERATIONAL';
          stateMutated = true;
        }
      }
      return copy;
    });

    if (syncedAssets > 0) {
      findings.push(`${syncedAssets} asset(s) had stale lastMaintenanceDate or missing status.`);
      if (isRepair && (focus === 'all' || focus === 'assets')) {
        fixesApplied.push(`Synced lastMaintenanceDate/status on ${syncedAssets} asset(s).`);
      }
    }

    let fixedTicketDates = 0;
    const nextTickets = tickets.map((tk) => {
      const d = String(tk.date || '');
      const ds = String(tk.dateStart || '');
      const df = String(tk.dateFinish || '');
      if (/\b20226\b/.test(d) || /\b20226\b/.test(ds) || /\b20226\b/.test(df)) {
        fixedTicketDates += 1;
        if (isRepair && (focus === 'all' || focus === 'helpdesk')) {
          stateMutated = true;
          return {
            ...tk,
            date: d.replace(/\b20226\b/g, '2026'),
            dateStart: ds.replace(/\b20226\b/g, '2026'),
            dateFinish: df.replace(/\b20226\b/g, '2026'),
          };
        }
      }
      return tk;
    });
    if (fixedTicketDates > 0) {
      findings.push(`${fixedTicketDates} helpdesk ticket(s) contained a 20226 year typo.`);
      if (isRepair && (focus === 'all' || focus === 'helpdesk')) {
        fixesApplied.push(`Fixed year typo on ${fixedTicketDates} helpdesk ticket(s).`);
      }
    }

    if (isRepair && stateMutated) {
      if (focus === 'all' || focus === 'pm') stores.cmms.payload.maintenanceTasks = nextTasks;
      if (focus === 'all' || focus === 'assets') stores.cmms.payload.assets = nextAssets;
      if (focus === 'all' || focus === 'helpdesk') stores.cmms.payload.helpdeskTickets = nextTickets;
      persistCmmsMutation();
    }

    const ms = stores.monitor.monitorState;
    const hasMonitorError =
      String(ms.lastSyncStatus || '').toLowerCase() === 'error' || Boolean(ms.lastError);
    if (hasMonitorError) {
      findings.push('Background monitor worker recorded an error state.');
      if (isRepair && (focus === 'all' || focus === 'monitor')) {
        ms.lastSyncStatus = 'ok';
        ms.lastError = undefined;
        ms.updatedAt = new Date().toISOString();
        onMonitorStateUpdated();
        fixesApplied.push('Cleared stuck error state on background delta monitor.');
      }
    }

    if (isRepair && fixesApplied.length > 0) {
      executedActions.push({
        tool: 'diagnose_and_repair_cmms',
        summary: `Repaired ${fixesApplied.length} CMMS issue group(s)`,
        affectedCount: fixesApplied.length,
        items: fixesApplied,
      });
    }

    return {
      ok: true,
      mode: isRepair ? 'repair' : 'inspect',
      healthy: findings.length === 0 || (isRepair && fixesApplied.length >= findings.length),
      findingsCount: findings.length,
      findings,
      fixesApplied,
      summary:
        findings.length === 0
          ? 'All CMMS records, PM links, asset dates, and monitor states are healthy.'
          : isRepair
          ? `Analyzed ${findings.length} issue(s) and applied ${fixesApplied.length} repair(s).`
          : `Detected ${findings.length} issue(s) ready for repair.`,
    };
  }

  return { ok: false, error: `Unknown tool: ${toolName}` };
}

function isAllowedCorsOrigin(originHeader: string, reqHost: string): boolean {
  try {
    const parsed = new URL(originHeader);
    const originHost = parsed.host.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    if (reqHost && originHost === reqHost.toLowerCase()) return true;
    if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    const appUrl = (process.env.APP_URL || '').trim();
    if (appUrl && appUrl !== 'MY_APP_URL') {
      try {
        if (new URL(appUrl).origin.toLowerCase() === parsed.origin.toLowerCase()) {
          return true;
        }
      } catch {
        // ignore invalid APP_URL
      }
    }
    if (
      hostname.endsWith('.github.io') ||
      hostname.endsWith('.pages.dev') ||
      hostname.endsWith('.netlify.app') ||
      hostname.endsWith('.run.app')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function startServer(): Promise<void> {
  const vouchersStore = ensureVouchersStore();
  getAllowedEmailsStore();

  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use((req, _res, next) => {
    if (
      req.url === '/TRISTELLAR-IT/api' ||
      req.url.startsWith('/TRISTELLAR-IT/api/')
    ) {
      req.url = req.url.slice('/TRISTELLAR-IT'.length);
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const host = String(req.headers.host || '');
    if (origin && isAllowedCorsOrigin(origin, host)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization'
    );
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  const httpServer = http.createServer(app);

  // ---------- Health Route ----------

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // ---------- Login Email Allowlist Verification & Admin Management ----------

  app.post('/api/auth/check', async (req: Request, res: Response) => {
    const verified = await verifyFirebaseToken(req, res);
    if (!verified) return;

    const approved = isEmailApproved(verified.email);
    if (!approved) {
      return res.status(403).json({
        ok: false,
        approved: false,
        email: verified.email,
        code: 'EMAIL_NOT_APPROVED',
        error: `Access denied: ${verified.email} is not on the approved login list. Contact the IT administrator (${ADMIN_EMAIL}).`,
      });
    }

    return res.json({
      ok: true,
      approved: true,
      email: verified.email,
      isAdmin: verified.isAdmin,
      role: verified.isAdmin ? 'IT Lead' : 'IT Operator',
    });
  });

  app.get('/api/admin/allowed-emails', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req, res);
    if (!admin) return;
    const store = getAllowedEmailsStore();
    return res.json({
      ok: true,
      adminEmail: ADMIN_EMAIL,
      updatedAt: store.updatedAt,
      entries: store.entries,
    });
  });

  app.post('/api/admin/allowed-emails', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req, res);
    if (!admin) return;

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      email?: unknown;
      label?: unknown;
    };
    const email = normalizeApprovedEmail(body.email);
    if (!email) {
      return res.status(400).json({
        error: 'Please enter a valid email address (for example, operator@gmail.com).',
      });
    }
    if (email === ADMIN_EMAIL) {
      return res.status(400).json({
        error: 'The primary administrator email is already permanently approved.',
      });
    }

    const label = sanitizeEmailLabel(body.label);
    const store = getAllowedEmailsStore();
    const existingIdx = store.entries.findIndex((item) => item.email === email);
    if (existingIdx < 0 && store.entries.length >= MAX_ALLOWED_EMAILS) {
      return res.status(400).json({
        error: `Approved email limit reached (${MAX_ALLOWED_EMAILS} maximum accounts).`,
      });
    }

    const entry: AllowedEmailEntry = {
      email,
      label,
      addedBy: admin.email,
      addedAt: new Date().toISOString(),
      isAdmin: false,
    };

    const nextEntries =
      existingIdx >= 0
        ? store.entries.map((item, idx) => (idx === existingIdx ? entry : item))
        : [...store.entries, entry];

    const updated = saveAllowedEmailsStore(nextEntries);
    return res.status(existingIdx >= 0 ? 200 : 201).json({
      ok: true,
      entry: updated.entries.find((item) => item.email === email) || entry,
      updatedAt: updated.updatedAt,
      entries: updated.entries,
    });
  });

  app.delete('/api/admin/allowed-emails', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req, res);
    if (!admin) return;

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      email?: unknown;
    };
    const rawEmail =
      typeof req.query.email === 'string' ? req.query.email : body.email;
    const targetEmail = normalizeApprovedEmail(rawEmail);
    if (!targetEmail) {
      return res.status(400).json({
        error: 'A valid target email address is required.',
      });
    }
    if (targetEmail === ADMIN_EMAIL) {
      return res.status(400).json({
        error: 'The primary administrator email cannot be removed.',
      });
    }

    const store = getAllowedEmailsStore();
    if (!store.entries.some((item) => item.email === targetEmail)) {
      return res.status(404).json({
        error: 'Email was not found in the approved login list.',
      });
    }

    const updated = saveAllowedEmailsStore(
      store.entries.filter((item) => item.email !== targetEmail)
    );
    return res.json({
      ok: true,
      removed: targetEmail,
      updatedAt: updated.updatedAt,
      entries: updated.entries,
    });
  });

  // ---------- Public Ruijie Voucher Registration Route ----------

  app.post('/api/public/vouchers', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const fullName =
      typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 120) : '';
    if (!fullName) {
      return res.status(400).json({ error: 'Full name is required.' });
    }

    const rawDevice = String(body.deviceType || '').trim() as VoucherDeviceType;
    const deviceType: VoucherDeviceType = VALID_DEVICE_TYPES.has(rawDevice)
      ? rawDevice
      : 'Company Laptop';
    const userGroup: 'Employee' | 'GUEST' =
      String(body.userGroup || '').toUpperCase() === 'GUEST' ? 'GUEST' : 'Employee';
    const submittedAt =
      typeof body.submittedAt === 'string' && !Number.isNaN(Date.parse(body.submittedAt))
        ? body.submittedAt
        : new Date().toISOString();

    const submission: WifiVoucherSubmission = {
      id:
        typeof body.id === 'string' && body.id.trim()
          ? body.id.trim().slice(0, 80)
          : makeId('wvs'),
      voucherCode:
        typeof body.voucherCode === 'string'
          ? body.voucherCode.trim().slice(0, 64)
          : '',
      fullName,
      employeeNumber:
        typeof body.employeeNumber === 'string'
          ? body.employeeNumber.trim().slice(0, 64)
          : '',
      userGroup,
      department:
        typeof body.department === 'string'
          ? body.department.trim().slice(0, 80)
          : '',
      branchLocation:
        typeof body.branchLocation === 'string'
          ? body.branchLocation.trim().slice(0, 80)
          : '',
      deviceType,
      alias: typeof body.alias === 'string' ? body.alias.trim().slice(0, 80) : '',
      phoneNumber:
        typeof body.phoneNumber === 'string'
          ? body.phoneNumber.trim().slice(0, 40)
          : '',
      macAddress:
        typeof body.macAddress === 'string' && body.macAddress.trim()
          ? body.macAddress.trim().slice(0, 48)
          : undefined,
      submittedAt,
    };

    const existingIdx = vouchersStore.submissions.findIndex(
      (s) =>
        s.id === submission.id ||
        (submission.voucherCode &&
          s.voucherCode.trim().toLowerCase() ===
            submission.voucherCode.trim().toLowerCase())
    );
    if (existingIdx >= 0) {
      vouchersStore.submissions[existingIdx] = submission;
    } else {
      vouchersStore.submissions = [submission, ...vouchersStore.submissions];
    }
    saveVouchersStore(vouchersStore);

    return res.status(201).json({ ok: true, submission });
  });

  // ---------- Protected Voucher Portal Routes ----------

  app.get('/api/vouchers', async (req: Request, res: Response) => {
    const user = await requireFirebaseAuth(req, res);
    if (!user) return;
    res.json({ submissions: vouchersStore.submissions });
  });

  app.delete('/api/vouchers/:id', async (req: Request, res: Response) => {
    const user = await requireFirebaseAuth(req, res);
    if (!user) return;
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Missing submission ID.' });
    vouchersStore.submissions = vouchersStore.submissions.filter((s) => s.id !== id);
    saveVouchersStore(vouchersStore);
    res.json({ ok: true });
  });

  // ---------- Protected Stateless Delta Monitor AI Sync Route ----------

  app.post('/api/monitor/sync', async (req: Request, res: Response) => {
    try {
      const authUser = await requireFirebaseAuth(req, res);
      if (!authUser) return;

      const syncStartedAt = new Date().toISOString();
      const bodyObj = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        resetWindowHours?: unknown;
        cmmsSnapshot?: unknown;
        itNotes?: unknown;
        monitorState?: unknown;
      };
      const requestedHours =
        typeof bodyObj.resetWindowHours === 'number' &&
        Number.isFinite(bodyObj.resetWindowHours)
          ? Math.min(720, Math.max(1, bodyObj.resetWindowHours))
          : null;

      const incomingMonitor =
        bodyObj.monitorState && typeof bodyObj.monitorState === 'object'
          ? (bodyObj.monitorState as Partial<MonitorState>)
          : null;

      const fallbackWatermark = new Date(
        Date.now() - (requestedHours ?? 24) * 60 * 60 * 1000
      ).toISOString();
      const previousWatermark =
        requestedHours !== null
          ? fallbackWatermark
          : incomingMonitor?.lastCheckedAt || fallbackWatermark;

      const rawSnapshot =
        bodyObj.cmmsSnapshot && typeof bodyObj.cmmsSnapshot === 'object'
          ? (bodyObj.cmmsSnapshot as Partial<CmmsDatabase>)
          : structuredClone(SEED_DATABASE);
      const normalizedSnapshot = normalizeCmmsPayloadServer(rawSnapshot);
      const reqCmmsStore: CmmsStateStore = {
        version: 1,
        updatedAt: normalizedSnapshot.updatedAt,
        updatedBy: authUser.displayName,
        payload: normalizedSnapshot,
      };
      const reqTeamStore: TeamCollabStore = {
        version: 1,
        messages: [],
        notes: Array.isArray(bodyObj.itNotes) ? (bodyObj.itNotes as ItNote[]) : [],
      };

      const deltas = collectDeltasSinceFromStores(
        { cmms: reqCmmsStore, team: reqTeamStore, vouchers: vouchersStore },
        previousWatermark
      );

      if (deltas.length === 0) {
        const nextMonitorState: MonitorState = {
          id: MONITOR_STATE_ID,
          lastCheckedAt: syncStartedAt,
          lastSyncStatus: 'no_deltas',
          lastDeltaCount: 0,
          updatedAt: syncStartedAt,
        };

        return res.json({
          synced: true,
          skippedGemini: true,
          deltasFound: 0,
          upserted: 0,
          previousWatermark,
          lastCheckedAt: syncStartedAt,
          deltas: [],
          monitorState: nextMonitorState,
          message: 'No new or updated CMMS records since last check.',
        });
      }

      let usedGemini = false;
      let aiSummaries: Array<{
        sourceKey: string;
        category: string;
        severity: DeltaSeverity;
        title: string;
        summary: string;
      }> = [];

      if (hasConfiguredGeminiApiKey()) {
        try {
          aiSummaries = await summarizeDeltasWithGemini(deltas);
          usedGemini = true;
        } catch (geminiErr) {
          if (geminiErr instanceof GeminiAuthError) {
            return res.status(401).json({ error: geminiErr.message });
          }
          throw geminiErr;
        }
      } else {
        aiSummaries = deltas.map((d) => ({
          sourceKey: d.sourceKey,
          category: d.fallbackCategory,
          severity: d.fallbackSeverity,
          title: d.fallbackTitle,
          summary: d.fallbackSummary,
        }));
      }

      const deltaBySourceKey = new Map<string, RawDeltaCandidate>();
      for (const d of deltas) {
        deltaBySourceKey.set(d.sourceKey, d);
      }

      const nowIso = new Date().toISOString();
      const upsertedDeltas: CmmsDelta[] = [];

      for (const summaryItem of aiSummaries) {
        const matched = deltaBySourceKey.get(summaryItem.sourceKey);
        if (!matched) continue;
        const idHash = crypto
          .createHash('sha256')
          .update(matched.sourceKey)
          .digest('hex')
          .slice(0, 16);
        const id = `delta-${idHash}`;
        upsertedDeltas.push({
          id,
          sourceKey: matched.sourceKey,
          sourceTable: matched.sourceTable,
          sourceId: matched.sourceId,
          category: summaryItem.category,
          severity: summaryItem.severity,
          title: summaryItem.title,
          summary: summaryItem.summary,
          status: 'unacknowledged',
          detectedAt: matched.changedAt,
          updatedAt: nowIso,
        });
      }

      const nextMonitorState: MonitorState = {
        id: MONITOR_STATE_ID,
        lastCheckedAt: syncStartedAt,
        lastSyncStatus: 'ok',
        lastDeltaCount: upsertedDeltas.length,
        updatedAt: nowIso,
      };

      return res.json({
        synced: true,
        skippedGemini: !usedGemini,
        deltasFound: deltas.length,
        upserted: upsertedDeltas.length,
        previousWatermark,
        lastCheckedAt: syncStartedAt,
        deltas: upsertedDeltas,
        monitorState: nextMonitorState,
        message: usedGemini
          ? undefined
          : `Detected ${upsertedDeltas.length} change(s) via direct server scan.`,
      });
    } catch (err) {
      if (err instanceof GeminiQuotaError || isGeminiQuotaExceeded(err)) {
        return res.status(429).json({
          error:
            err instanceof GeminiQuotaError
              ? err.message
              : 'Gemini API rate limit or quota reached. Please wait a minute and retry.',
        });
      }
      if (isGeminiTransientError(err)) {
        return res.status(503).json({
          error:
            'The AI model is experiencing temporary high demand across Gemini servers. Please retry in a few seconds.',
        });
      }
      console.error('Monitor sync error:', sanitizeGeminiErrorDetail(err) || err);
      const detail = sanitizeGeminiErrorDetail(err);
      const message =
        detail || (err instanceof Error ? err.message : 'Unexpected monitor sync error.');
      return res.status(500).json({ error: message });
    }
  });

  // ---------- Protected Stateless AI Agent Chat Route ----------

  app.post(
    ['/api/agent/chat', '/TRISTELLAR-IT/api/agent/chat'],
    async (req: Request, res: Response) => {
      try {
        const user = await requireFirebaseAuth(req, res);
        if (!user) return;
        const operatorName = user.displayName;

        const bodyObj = (req.body && typeof req.body === 'object' ? req.body : {}) as {
          agentId?: unknown;
          message?: unknown;
          attachments?: unknown;
          history?: unknown;
          allowWriteActions?: unknown;
          model?: unknown;
          cmmsSnapshot?: unknown;
          itNotes?: unknown;
          cmmsDeltas?: unknown;
          monitorState?: unknown;
        };
        const allowWriteActions = bodyObj.allowWriteActions !== false;
        const requestedModelRaw =
          typeof bodyObj.model === 'string' ? bodyObj.model.trim() : '';
        const selectedModel =
          requestedModelRaw === 'gemini-3.1-flash-lite'
            ? 'gemini-3.1-flash-lite'
            : 'gemini-4-hydrogen';
        const selectedThinkingLevel =
          requestedModelRaw === 'gemini-4-hydrogen-deep'
            ? ThinkingLevel.MEDIUM
            : ThinkingLevel.LOW;

        const rawAgentId = String(bodyObj.agentId || 'all').trim() as AgentChatId;
        const agentId: AgentChatId = Object.prototype.hasOwnProperty.call(
          AGENT_PERSONAS,
          rawAgentId
        )
          ? rawAgentId
          : 'all';
        const persona = AGENT_PERSONAS[agentId];

        const ALLOWED_CHAT_IMAGE_MIME = new Set([
          'image/jpeg',
          'image/png',
          'image/webp',
          'image/gif',
        ]);
        const MAX_CHAT_IMAGES = 4;
        const MAX_SINGLE_IMAGE_BASE64_CHARS = 5_500_000;
        const MAX_TOTAL_IMAGE_BASE64_CHARS = 12_000_000;

        if (
          bodyObj.attachments !== undefined &&
          !Array.isArray(bodyObj.attachments)
        ) {
          return res.status(400).json({ error: 'Invalid attachments format.' });
        }

        const rawAttachments = Array.isArray(bodyObj.attachments)
          ? bodyObj.attachments
          : [];
        if (rawAttachments.length > MAX_CHAT_IMAGES) {
          return res.status(400).json({
            error: `You can attach up to ${MAX_CHAT_IMAGES} photos per message.`,
          });
        }

        const validatedAttachments: Array<{
          mimeType: string;
          dataBase64: string;
          name?: string;
        }> = [];
        let totalBase64Chars = 0;

        for (const item of rawAttachments) {
          if (!item || typeof item !== 'object') {
            return res.status(400).json({ error: 'Invalid photo attachment item.' });
          }
          const rec = item as {
            mimeType?: unknown;
            dataBase64?: unknown;
            name?: unknown;
          };
          const mimeType = String(rec.mimeType || '').trim().toLowerCase();
          if (!ALLOWED_CHAT_IMAGE_MIME.has(mimeType)) {
            return res.status(400).json({
              error: 'Unsupported photo format. Please upload JPEG, PNG, WebP, or GIF.',
            });
          }
          const rawB64 = String(rec.dataBase64 || '').trim();
          const cleanedB64 = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
          if (
            !cleanedB64 ||
            cleanedB64.length > MAX_SINGLE_IMAGE_BASE64_CHARS ||
            !/^[A-Za-z0-9+/=]+$/.test(cleanedB64)
          ) {
            return res.status(400).json({
              error: 'Photo attachment is empty, invalid, or exceeds the 4 MB limit.',
            });
          }
          totalBase64Chars += cleanedB64.length;
          if (totalBase64Chars > MAX_TOTAL_IMAGE_BASE64_CHARS) {
            return res.status(400).json({
              error: 'Total attached photo payload is too large for one message.',
            });
          }
          const safeName =
            typeof rec.name === 'string'
              ? rec.name.replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 80)
              : undefined;
          validatedAttachments.push({
            mimeType,
            dataBase64: cleanedB64,
            ...(safeName ? { name: safeName } : {}),
          });
        }

        const userMessage =
          typeof bodyObj.message === 'string' ? bodyObj.message.trim().slice(0, 1500) : '';
        if (!userMessage && validatedAttachments.length === 0) {
          return res.status(400).json({
            error: 'Message or photo attachment cannot be empty.',
          });
        }
        const effectiveUserMessage =
          userMessage ||
          'Please inspect the attached photo(s) in the context of TRISTELLAR IT CMMS operations, identify any visible asset/equipment tags, errors, parts, or issues, and recommend next steps.';

        const rawHistory = Array.isArray(bodyObj.history) ? bodyObj.history : [];
        const formattedHistory: Content[] = rawHistory
          .filter(
            (item): item is { role: unknown; text: unknown } =>
              Boolean(item && typeof item === 'object')
          )
          .slice(-12)
          .map((item) => {
            const role: 'user' | 'model' = item.role === 'model' ? 'model' : 'user';
            const text =
              typeof item.text === 'string' ? item.text.trim().slice(0, 2000) : '';
            return { role, parts: [{ text }] };
          })
          .filter((item) => Boolean(item.parts?.[0]?.text));

        const rawSnapshot =
          bodyObj.cmmsSnapshot && typeof bodyObj.cmmsSnapshot === 'object'
            ? (bodyObj.cmmsSnapshot as Partial<CmmsDatabase>)
            : structuredClone(SEED_DATABASE);
        const normalizedSnapshot = normalizeCmmsPayloadServer(rawSnapshot);

        const defaultWatermark = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const rawMonitorState =
          bodyObj.monitorState && typeof bodyObj.monitorState === 'object'
            ? (bodyObj.monitorState as Partial<MonitorState>)
            : null;
        const monitorState: MonitorState = {
          id: MONITOR_STATE_ID,
          lastCheckedAt: rawMonitorState?.lastCheckedAt || defaultWatermark,
          lastSyncStatus: rawMonitorState?.lastSyncStatus || 'ok',
          lastDeltaCount: Number(rawMonitorState?.lastDeltaCount ?? 0),
          lastError: rawMonitorState?.lastError || undefined,
          updatedAt: rawMonitorState?.updatedAt || new Date().toISOString(),
        };

        const reqStores = {
          cmms: {
            version: 1,
            updatedAt: normalizedSnapshot.updatedAt,
            updatedBy: operatorName,
            payload: normalizedSnapshot,
          },
          monitor: {
            monitorState,
            deltas: Array.isArray(bodyObj.cmmsDeltas)
              ? (bodyObj.cmmsDeltas as CmmsDelta[])
              : [],
          },
          team: {
            version: 1,
            messages: [] as TeamChatMessage[],
            notes: Array.isArray(bodyObj.itNotes) ? (bodyObj.itNotes as ItNote[]) : [],
          },
          vouchers: vouchersStore,
        };

        let cmmsMutated = false;
        const createdNotes: ItNote[] = [];
        const mutatedDeltas: CmmsDelta[] = [];
        let monitorStateMutated = false;

        const apiKey = getValidatedGeminiApiKey();
        const contextSnapshot = gatherAgentChatContextFromStores(reqStores, agentId);

        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const authorizationInstruction = allowWriteActions
          ? [
              `Operator Write Authorization: GRANTED for signed-in operator "${operatorName}".`,
              'You HAVE live function-calling tools to search, diagnose, repair, and modify CMMS records (delete_pm_tasks, update_pm_tasks, update_asset, update_spare_part, create_it_note, update_delta_alerts, diagnose_and_repair_cmms, plus inspect_cmms_health, search_pm_tasks, search_assets, search_spare_parts).',
              'Never claim you are read-only or lack permissions when Write Authorization is GRANTED.',
              'SELF-REPAIR PROTOCOL: If any tool returns ok: false, an error, or 0 matches, NEVER stop or apologize immediately. Analyze the error and diagnosticHint, call search_pm_tasks / search_assets / search_spare_parts / inspect_cmms_health to inspect the real data, adjust your arguments or run diagnose_and_repair_cmms, and retry automatically. Clearly state the root cause found and the fix applied.',
              'When the operator asks you to check/fix errors or self-repair, call diagnose_and_repair_cmms directly.',
              'Only ask for clarification if a destructive request is ambiguous (e.g. "delete all tasks" without a year, status, or sequence list).',
            ].join('\n')
          : [
              'Operator Write Authorization: READ-ONLY MODE (toggled off by the operator).',
              'You still have read/diagnostic tools (search_pm_tasks, search_assets, search_spare_parts, inspect_cmms_health) to analyze errors and inspect full records.',
              'If the operator asks you to repair or modify CMMS records, explain that Write Authorization is toggled off — they can click "Edits Authorized" in the top bar of this chat drawer.',
            ].join('\n');

        const systemInstruction = [
          `You are ${persona.name} (${persona.role}) inside the TRISTELLAR IT DEPT. CMMS workspace.`,
          persona.guidance,
          authorizationInstruction,
          'Always ground your answers strictly in the live CMMS operational snapshot and tool results.',
          'When the operator attaches or captures photos (hardware labels, asset tags, error screens, printer status, network gear, or spare parts), examine the visual details closely, cross-check CMMS records with search tools when relevant, and provide clear diagnostic or next-step guidance.',
          'Format replies cleanly with short sentences or concise bullet lines; avoid decorative markdown clutter.',
          '',
          `Live CMMS Operational Snapshot (${new Date().toISOString()}):`,
          JSON.stringify(contextSnapshot),
        ].join('\n');

        const activeTools = [
          {
            functionDeclarations: allowWriteActions
              ? [...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS]
              : AGENT_READ_TOOLS,
          },
        ];

        const userParts: Part[] = [
          ...validatedAttachments.map((att) => ({
            inlineData: {
              mimeType: att.mimeType,
              data: att.dataBase64,
            },
          })),
          { text: effectiveUserMessage },
        ];

        const contents: Content[] = [
          ...formattedHistory,
          { role: 'user', parts: userParts },
        ];

        const executedActions: AgentExecutedAction[] = [];
        let replyText = '';
        let finalResponseText = '';
        let serverSelfRepair:
          | {
              repaired: boolean;
              errorCategory: string;
              originalError: string;
              diagnosis: string;
              fixApplied: string;
              checksRun: string[];
            }
          | undefined;

        for (let step = 0; step < 6; step++) {
          let stepResponse;
          try {
            stepResponse = await runGeminiWithRetryAndFallback(selectedModel, (model) =>
              ai.models.generateContent({
                model,
                contents,
                config: {
                  systemInstruction,
                  tools: activeTools,
                  ...(model === 'gemini-4-hydrogen'
                    ? { thinkingConfig: { thinkingLevel: selectedThinkingLevel } }
                    : {}),
                },
              })
            );
          } catch (stepErr) {
            if (isGeminiAuthFailure(stepErr) || isGeminiQuotaExceeded(stepErr)) {
              throw stepErr;
            }
            const errMsg =
              sanitizeGeminiErrorDetail(stepErr) ||
              (stepErr instanceof Error ? stepErr.message : 'Model step failed');
            const trimmedContents = contents.slice(-2);
            stepResponse = await ai.models.generateContent({
              model: 'gemini-3.1-flash-lite',
              contents: trimmedContents,
              config: {
                systemInstruction,
                tools: activeTools,
              },
            });
            serverSelfRepair = {
              repaired: true,
              errorCategory: 'transient_model',
              originalError: errMsg,
              diagnosis: 'Primary model turn failed; analyzed prompt/model state.',
              fixApplied: 'Switched to gemini-3.1-flash-lite with compacted turn context.',
              checksRun: ['Retried Gemini turn on fallback model with trimmed context'],
            };
          }

          const modelContent = stepResponse.candidates?.[0]?.content;
          const functionCalls = stepResponse.functionCalls ?? [];

          if (functionCalls.length === 0) {
            finalResponseText = (stepResponse.text || '').trim();
            if (!finalResponseText && step === 0) {
              const fallbackRes = await ai.models.generateContent({
                model: 'gemini-3.1-flash-lite',
                contents: [{ role: 'user', parts: userParts }],
                config: { systemInstruction },
              });
              finalResponseText = (fallbackRes.text || '').trim();
              if (finalResponseText) {
                serverSelfRepair = {
                  repaired: true,
                  errorCategory: 'transient_model',
                  originalError: 'Primary model returned an empty response.',
                  diagnosis: 'Empty response detected on primary turn.',
                  fixApplied: 'Re-queried gemini-3.1-flash-lite cleanly to complete reply.',
                  checksRun: ['Verified empty response and retried on fallback model'],
                };
              }
            }
            break;
          }

          if (modelContent) {
            contents.push(modelContent);
          }

          const responseParts = [];
          for (const call of functionCalls) {
            const callName = call.name || '';
            const callArgs =
              call.args && typeof call.args === 'object'
                ? (call.args as Record<string, unknown>)
                : {};
            let toolOutput: Record<string, unknown>;
            try {
              toolOutput = await executeAgentTool({
                stores: reqStores,
                onCmmsMutated: () => {
                  cmmsMutated = true;
                },
                onNoteCreated: (note) => {
                  createdNotes.push(note);
                },
                onDeltasUpdated: (list) => {
                  mutatedDeltas.push(...list);
                },
                onMonitorStateUpdated: () => {
                  monitorStateMutated = true;
                },
                operatorName,
                allowWriteActions,
                toolName: callName,
                args: callArgs,
                executedActions,
              });
            } catch (toolErr) {
              toolOutput = {
                ok: false,
                error:
                  toolErr instanceof Error ? toolErr.message : 'Tool execution failed.',
                diagnosticHint:
                  'Analyze this tool error, adjust arguments or run inspect_cmms_health / search tools, and retry.',
              };
            }

            responseParts.push({
              functionResponse: {
                id: call.id,
                name: callName,
                response: toolOutput,
              },
            });
          }

          contents.push({
            role: 'user',
            parts: responseParts,
          });
        }

        replyText = finalResponseText.trim();
        if (!replyText && executedActions.length > 0) {
          replyText = executedActions.map((a) => `• ${a.summary}`).join('\n');
        }
        if (!replyText) {
          return res.status(502).json({
            error: 'The agent returned an empty response. Please try again.',
          });
        }

        return res.json({
          ok: true,
          agentId,
          agentName: persona.name,
          reply: replyText,
          answeredAt: new Date().toISOString(),
          actions: executedActions,
          authorized: allowWriteActions,
          ...(cmmsMutated ? { updatedCmms: reqStores.cmms.payload } : {}),
          ...(createdNotes.length > 0 ? { createdNotes } : {}),
          ...(mutatedDeltas.length > 0 ? { updatedDeltas: mutatedDeltas } : {}),
          ...(monitorStateMutated ? { updatedMonitorState: reqStores.monitor.monitorState } : {}),
          ...(serverSelfRepair ? { selfRepair: serverSelfRepair } : {}),
        });
      } catch (err) {
        if (err instanceof GeminiAuthError) {
          return res.status(401).json({ error: err.message });
        }
        if (err instanceof GeminiQuotaError || isGeminiQuotaExceeded(err)) {
          return res.status(429).json({
            error:
              err instanceof GeminiQuotaError
                ? err.message
                : 'Gemini API rate limit or quota reached. Please wait a minute and retry.',
          });
        }
        if (isGeminiTransientError(err)) {
          return res.status(503).json({
            error:
              'The AI model is experiencing temporary high demand across Gemini servers. Please retry in a few seconds.',
          });
        }
        console.error('Agent chat error:', sanitizeGeminiErrorDetail(err) || err);
        const detail = sanitizeGeminiErrorDetail(err);
        const message =
          detail || (err instanceof Error ? err.message : 'Unexpected agent chat error.');
        return res.status(500).json({ error: message });
      }
    }
  );

  app.all('/api/*', (_req: Request, res: Response) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/IT-Department', express.static(distDir));
    app.use('/TRISTELLAR-IT', express.static(distDir));
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`TRISTELLAR IT DEPT. CMMS server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
