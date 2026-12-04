import type {
  ActiveModule,
  AgentChatId,
  AgentChatMessage,
  AgentChatResponse,
  CmmsDatabase,
  CmmsDelta,
  ItNote,
  MonitorState,
} from '../types/cmms';
import { getApiCandidateUrls } from './apiOrigin';
import { getFreshAuthToken } from './auth';
import {
  runAgentSelfRepair,
  type SelfRepairResult,
} from './agentSelfRepair';

export interface AgentChatProfile {
  id: AgentChatId;
  name: string;
  shortName: string;
  role: string;
  stationId?: string;
  moduleTarget?: ActiveModule;
  moduleSubTab?: string;
  moduleLabel?: string;
  starterPrompts: string[];
}

export const AGENT_CHAT_PROFILES: AgentChatProfile[] = [
  {
    id: 'all',
    name: 'CMMS Ops Coordinator',
    shortName: 'All Agents',
    role: 'Cross-Station Operations Lead',
    starterPrompts: [
      'Give me a morning briefing across assets, PM, helpdesk, and urgent parts.',
      'What needs immediate attention right now?',
      'Which branch has the most issues or pending tasks?',
    ],
  },
  {
    id: 'assets-fleet',
    name: 'Asset & Fleet Agent',
    shortName: 'Asset & Fleet',
    role: 'Hardware Registry & Status',
    stationId: 'assets-fleet',
    moduleTarget: 'assets',
    moduleLabel: 'Open Asset Registry',
    starterPrompts: [
      'Which assets are currently DOWN, DEGRADED, or in MAINTENANCE?',
      'Summarize asset counts by branch location.',
      'Which branch needs hardware replacement priority?',
    ],
  },
  {
    id: 'preventive-maint',
    name: 'Preventive Maint. Agent',
    shortName: 'Preventive Maint.',
    role: 'Quarterly PM & Audits',
    stationId: 'preventive-maint',
    moduleTarget: 'maintenance',
    moduleLabel: 'Open Preventive Maint.',
    starterPrompts: [
      'How many PM tasks are Pending vs Done?',
      'List the next pending PM work orders and their technicians.',
      'Which quarter has the biggest PM backlog?',
    ],
  },
  {
    id: 'helpdesk-triage',
    name: 'Helpdesk Triage Agent',
    shortName: 'Helpdesk Triage',
    role: 'Branch Tickets & SLA',
    stationId: 'helpdesk-triage',
    moduleTarget: 'helpdesk',
    moduleLabel: 'Open Helpdesk',
    starterPrompts: [
      'What are the most frequent helpdesk ticket categories?',
      'Summarize recent branch tickets and who attended them.',
      'Are there recurring issues we can reduce permanently?',
    ],
  },
  {
    id: 'parts-disposal',
    name: 'Parts & Disposal Agent',
    shortName: 'Parts & Disposal',
    role: 'Urgent Spares & Turnovers',
    stationId: 'parts-disposal',
    moduleTarget: 'parts',
    moduleLabel: 'Open Parts & Disposal',
    starterPrompts: [
      'Which spare parts are urgent or out of stock?',
      'List items marked for disposal or turnover.',
      'What should we reorder first this week?',
    ],
  },
  {
    id: 'wifi-portal',
    name: 'Wi-Fi Portal Agent',
    shortName: 'Wi-Fi Portal',
    role: 'Ruijie Vouchers & Devices',
    stationId: 'wifi-portal',
    moduleTarget: 'comms',
    moduleSubTab: 'wifi',
    moduleLabel: 'Open Wi-Fi Vouchers',
    starterPrompts: [
      'How many Wi-Fi vouchers are Available vs Used?',
      'Summarize recent Ruijie portal check-ins.',
      'Do we have enough voucher stock across device types?',
    ],
  },
  {
    id: 'comms-handover',
    name: 'Comms & Handover Agent',
    shortName: 'Comms & Handover',
    role: 'IT Notes, Chat & Directory',
    stationId: 'comms-handover',
    moduleTarget: 'team',
    moduleLabel: 'Open Team & Notes',
    starterPrompts: [
      'Summarize recent IT handover notes and team chat updates.',
      'Are there any pinned incidents or runbooks?',
      'How many AnyDesk and radio endpoints are tracked?',
    ],
  },
];

export function getAgentChatProfile(agentId: AgentChatId): AgentChatProfile {
  return (
    AGENT_CHAT_PROFILES.find((profile) => profile.id === agentId) ||
    AGENT_CHAT_PROFILES[0]
  );
}

export interface AgentModelOption {
  id: string;
  label: string;
  badge: string;
}

export const AGENT_MODEL_OPTIONS: AgentModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    badge: 'Balanced',
  },
  {
    id: 'gemini-4-hydrogen-deep',
    label: 'Gemini 4 Hydrogen (Deep)',
    badge: 'Reasoning',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    badge: 'Fast',
  },
];

export interface AgentChatMutationPayload {
  updatedCmms?: CmmsDatabase;
  createdNotes?: ItNote[];
  updatedDeltas?: CmmsDelta[];
  updatedMonitorState?: MonitorState;
}

let latestLiveContextGetter: (() => {
  cmmsSnapshot?: CmmsDatabase;
  itNotes?: ItNote[];
  cmmsDeltas?: CmmsDelta[];
  monitorState?: MonitorState | null;
}) | null = null;

let onMutationHandler: ((mutations: AgentChatMutationPayload) => void) | null = null;

export function registerAgentLiveContext(
  getter: () => {
    cmmsSnapshot?: CmmsDatabase;
    itNotes?: ItNote[];
    cmmsDeltas?: CmmsDelta[];
    monitorState?: MonitorState | null;
  },
  onMutate: (mutations: AgentChatMutationPayload) => void
): () => void {
  latestLiveContextGetter = getter;
  onMutationHandler = onMutate;
  return () => {
    latestLiveContextGetter = null;
    onMutationHandler = null;
  };
}

export async function sendAgentChatMessage(params: {
  agentId: AgentChatId;
  message: string;
  attachments?: AgentChatMessage['attachments'];
  history: AgentChatMessage[];
  allowWriteActions?: boolean;
  compactHistoryLimit?: number;
  model?: string;
}): Promise<AgentChatResponse> {
  const accessToken = await getFreshAuthToken();
  if (!accessToken) {
    throw new Error('Sign in with your email and password to chat with agents.');
  }

  const historyLimit = Math.max(0, params.compactHistoryLimit ?? 12);
  const compactHistory = params.history
    .filter(
      (m) =>
        !m.error &&
        (m.text.trim().length > 0 || (m.attachments && m.attachments.length > 0))
    )
    .slice(-historyLimit)
    .map((m) => ({
      role: m.role,
      text:
        m.text.trim() ||
        `[Attached ${m.attachments?.length ?? 1} photo${
          (m.attachments?.length ?? 1) === 1 ? '' : 's'
        }]`,
    }));
  const allowWriteActions = params.allowWriteActions ?? true;
  const liveCtx = latestLiveContextGetter ? latestLiveContextGetter() : {};
  const payloadAttachments = (params.attachments ?? []).map((att) => ({
    mimeType: att.mimeType,
    dataBase64: att.dataBase64,
    ...(att.name ? { name: att.name } : {}),
  }));

  const candidates = getApiCandidateUrls('/api/agent/chat');

  let res: Response | null = null;
  for (const endpoint of candidates) {
    try {
      const attempt = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          agentId: params.agentId,
          message: params.message,
          ...(payloadAttachments.length > 0
            ? { attachments: payloadAttachments }
            : {}),
          history: compactHistory,
          allowWriteActions,
          ...(params.model ? { model: params.model } : {}),
          ...(liveCtx.cmmsSnapshot ? { cmmsSnapshot: liveCtx.cmmsSnapshot } : {}),
          ...(liveCtx.itNotes ? { itNotes: liveCtx.itNotes } : {}),
          ...(liveCtx.cmmsDeltas ? { cmmsDeltas: liveCtx.cmmsDeltas } : {}),
          ...(liveCtx.monitorState ? { monitorState: liveCtx.monitorState } : {}),
        }),
      });
      const ct = attempt.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        res = attempt;
        break;
      }
      res = attempt;
    } catch {
      // Network error; try next endpoint candidate
    }
  }

  const contentType = res?.headers.get('content-type') || '';
  if (!res || !contentType.includes('application/json')) {
    if (res && res.status >= 500) {
      throw new Error(
        `Agent chat server returned HTTP ${res.status}. Please retry in a moment.`
      );
    }
    throw new Error(
      'Agent chat endpoint (/api/agent/chat) could not be reached. Open the hosted server URL or enter your Hosted Backend Server URL below.'
    );
  }

  const payload = (await res.json()) as AgentChatResponse &
    AgentChatMutationPayload & { error?: string };
  if (!res.ok) {
    throw new Error(payload.error || `Agent chat failed (${res.status}).`);
  }

  if (
    onMutationHandler &&
    (payload.updatedCmms ||
      (payload.createdNotes && payload.createdNotes.length > 0) ||
      (payload.updatedDeltas && payload.updatedDeltas.length > 0) ||
      payload.updatedMonitorState)
  ) {
    onMutationHandler({
      updatedCmms: payload.updatedCmms,
      createdNotes: payload.createdNotes,
      updatedDeltas: payload.updatedDeltas,
      updatedMonitorState: payload.updatedMonitorState,
    });
  }

  return payload;
}

export async function sendAgentChatMessageWithSelfRepair(params: {
  agentId: AgentChatId;
  message: string;
  attachments?: AgentChatMessage['attachments'];
  history: AgentChatMessage[];
  allowWriteActions?: boolean;
  model?: string;
  onRepairProgress?: (statusText: string) => void;
}): Promise<{ response?: AgentChatResponse; repairResult?: SelfRepairResult }> {
  try {
    const response = await sendAgentChatMessage(params);
    return { response };
  } catch (err) {
    const rawError =
      err instanceof Error ? err.message : 'Unable to reach agent chat right now.';
    const repairResult = await runAgentSelfRepair({
      rawError,
      onProgress: params.onRepairProgress,
      retryOperation: (opts) =>
        sendAgentChatMessage({
          ...params,
          compactHistoryLimit: opts?.compactHistoryLimit,
        }),
    });
    if (repairResult.repaired && repairResult.response) {
      return { response: repairResult.response, repairResult };
    }
    return { repairResult };
  }
}
