import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  BellRing,
  Bot,
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Cpu,
  Headset,
  ImagePlus,
  MessageSquare,
  MessageSquareText,
  PackageSearch,
  PanelRight,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  ShieldOff,
  Trash2,
  User,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import {
  AGENT_MODEL_OPTIONS,
  getAgentChatProfile,
  sendAgentChatMessageWithSelfRepair,
} from '../../services/agentChat';
import { getSavedApiBaseUrl, saveApiBaseUrl } from '../../services/apiOrigin';
import { buildStationSnapshots } from '../../services/deltaMonitor';
import {
  MAX_CHAT_IMAGE_ATTACHMENTS,
  prepareImageAttachmentFromFile,
} from '../../utils/chatImages';
import { CameraCaptureOverlay } from '../ui/CameraCaptureOverlay';
import type {
  ActiveModule,
  AgentChatAttachment,
  AgentChatId,
  AgentChatMessage,
  AgentSelfRepairReport,
  CmmsDelta,
  DeltaStatus,
  MonitorState,
  MonitorStationSnapshot,
} from '../../types/cmms';

export type DrawerOpenMode = 'chat' | 'triage';
export type DrawerPresentation = 'drawer' | 'speech-bubble';

interface AgentChatDrawerProps {
  isOpen: boolean;
  mode: DrawerOpenMode;
  presentation?: DrawerPresentation;
  agentId: AgentChatId;
  deltas: CmmsDelta[];
  monitorState: MonitorState | null;
  operatorName: string;
  onClose: () => void;
  onTogglePresentation?: () => void;
  onSelectAgent?: (agentId: Exclude<AgentChatId, 'all'>) => void;
  onUpdateDeltaStatus?: (id: string, status: DeltaStatus) => Promise<void> | void;
  onOpenModule?: (module: ActiveModule, subTab?: string) => void;
  onDataMutated?: () => Promise<void> | void;
}

const AGENT_ICONS: Record<AgentChatId, React.ReactNode> = {
  all: <Bot className="w-4 h-4" />,
  'assets-fleet': <Server className="w-4 h-4" />,
  'preventive-maint': <ClipboardCheck className="w-4 h-4" />,
  'helpdesk-triage': <Headset className="w-4 h-4" />,
  'parts-disposal': <PackageSearch className="w-4 h-4" />,
  'wifi-portal': <Wifi className="w-4 h-4" />,
  'comms-handover': <MessageSquareText className="w-4 h-4" />,
};

function formatMessageTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderInlineMarkdown(line: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c-${keyIdx++}`}
          className="px-1 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes.length > 0 ? nodes : [line];
}

function renderFormattedChatText(text: string): React.ReactNode {
  const lines = text.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let bulletBuffer: string[] = [];
  let blockKey = 0;

  const flushBullets = () => {
    if (bulletBuffer.length === 0) return;
    blocks.push(
      <ul key={`ul-${blockKey++}`} className="list-disc pl-4 space-y-1 my-1">
        {bulletBuffer.map((item, idx) => (
          <li key={`li-${idx}`} className="break-words">
            {renderInlineMarkdown(item)}
          </li>
        ))}
      </ul>
    );
    bulletBuffer = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const bulletMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
    if (bulletMatch) {
      bulletBuffer.push(bulletMatch[1]);
      continue;
    }

    flushBullets();

    if (!trimmed) {
      blocks.push(<div key={`sp-${blockKey++}`} className="h-1.5" />);
      continue;
    }

    const headingMatch = /^#{1,3}\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <p key={`h-${blockKey++}`} className="font-semibold text-white mt-1">
          {renderInlineMarkdown(headingMatch[1])}
        </p>
      );
      continue;
    }

    blocks.push(
      <p key={`p-${blockKey++}`} className="break-words">
        {renderInlineMarkdown(rawLine)}
      </p>
    );
  }

  flushBullets();
  return <div className="space-y-1">{blocks}</div>;
}

export const AgentChatDrawer: React.FC<AgentChatDrawerProps> = ({
  isOpen,
  mode,
  presentation = 'drawer',
  agentId,
  deltas,
  monitorState,
  operatorName,
  onClose,
  onTogglePresentation,
  onUpdateDeltaStatus,
  onOpenModule,
  onDataMutated,
}) => {
  const [threads, setThreads] = useState<Partial<Record<AgentChatId, AgentChatMessage[]>>>(
    {}
  );
  const [selectedModel, setSelectedModel] = useState<string>(AGENT_MODEL_OPTIONS[0].id);
  const [draft, setDraft] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<AgentChatAttachment[]>([]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<AgentChatAttachment | null>(null);
  const [sending, setSending] = useState(false);
  const [allowWriteActions, setAllowWriteActions] = useState(true);
  const [showTriageQueue, setShowTriageQueue] = useState(mode === 'triage');
  const [updatingDeltaId, setUpdatingDeltaId] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [repairStatusText, setRepairStatusText] = useState<string | null>(null);
  const [repairReport, setRepairReport] = useState<AgentSelfRepairReport | null>(null);
  const [backendUrlDraft, setBackendUrlDraft] = useState<string>(() => getSavedApiBaseUrl());
  const [lastFailedTurn, setLastFailedTurn] = useState<{
    agentId: AgentChatId;
    text: string;
    attachments: AgentChatAttachment[];
    priorHistory: AgentChatMessage[];
    model: string;
  } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setShowTriageQueue(mode === 'triage');
      setChatError(null);
      setRepairStatusText(null);
      setRepairReport(null);
      setLastFailedTurn(null);
      setCameraOpen(false);
      setLightboxImage(null);
      setBackendUrlDraft(getSavedApiBaseUrl());
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else {
      setCameraOpen(false);
      setLightboxImage(null);
    }
  }, [isOpen, mode, agentId]);

  const stationSnapshots = useMemo(
    () => buildStationSnapshots(deltas, monitorState),
    [deltas, monitorState]
  );

  const stationById = useMemo(() => {
    const map = new Map<string, MonitorStationSnapshot>();
    for (const st of stationSnapshots) {
      map.set(st.id, st);
    }
    return map;
  }, [stationSnapshots]);

  const activeProfile = useMemo(() => getAgentChatProfile(agentId), [agentId]);

  const activeStation = activeProfile.stationId
    ? stationById.get(activeProfile.stationId) || null
    : null;

  const pendingDeltas = useMemo(() => {
    const tableSet = activeStation ? new Set(activeStation.sourceTables) : null;
    return deltas
      .filter((d) => {
        if (d.status !== 'unacknowledged') return false;
        if (!tableSet) return true;
        return tableSet.has(d.sourceTable);
      })
      .sort(
        (a, b) =>
          new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime()
      );
  }, [deltas, activeStation]);

  const activeMessages = threads[agentId] ?? [];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeMessages.length, sending, agentId]);

  if (!isOpen) return null;

  const appendImageFiles = async (files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;

    const remainingSlots = MAX_CHAT_IMAGE_ATTACHMENTS - pendingAttachments.length;
    if (remainingSlots <= 0) {
      setChatError(`You can attach up to ${MAX_CHAT_IMAGE_ATTACHMENTS} photos per message.`);
      return;
    }

    setChatError(null);
    const prepared: AgentChatAttachment[] = [];
    for (const file of incoming.slice(0, remainingSlots)) {
      try {
        const att = await prepareImageAttachmentFromFile(file);
        prepared.push(att);
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'Unable to attach selected photo.');
      }
    }
    if (prepared.length > 0) {
      setPendingAttachments((prev) =>
        [...prev, ...prepared].slice(0, MAX_CHAT_IMAGE_ATTACHMENTS)
      );
    }
  };

  const handleAttachmentCaptured = (attachment: AgentChatAttachment) => {
    setChatError(null);
    setPendingAttachments((prev) => {
      if (prev.length >= MAX_CHAT_IMAGE_ATTACHMENTS) {
        setChatError(`Maximum ${MAX_CHAT_IMAGE_ATTACHMENTS} photos per message reached.`);
        return prev;
      }
      return [...prev, attachment];
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void appendImageFiles(imageFiles);
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? draft).trim();
    const attachmentsToSend = overrideText ? [] : pendingAttachments;
    if ((!text && attachmentsToSend.length === 0) || sending) return;

    const targetAgent = agentId;
    const priorHistory = threads[targetAgent] ?? [];
    const modelToUse = selectedModel;

    const userMsg: AgentChatMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
      agentId: targetAgent,
      ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
    };

    if (!overrideText) {
      setDraft('');
      setPendingAttachments([]);
    }
    setChatError(null);
    setRepairStatusText(null);
    setRepairReport(null);
    setLastFailedTurn(null);
    setThreads((prev) => ({
      ...prev,
      [targetAgent]: [...(prev[targetAgent] ?? []), userMsg],
    }));
    setSending(true);

    try {
      const { response, repairResult } = await sendAgentChatMessageWithSelfRepair({
        agentId: targetAgent,
        message: text,
        attachments: attachmentsToSend,
        history: priorHistory,
        allowWriteActions,
        model: modelToUse,
        onRepairProgress: (statusText) => setRepairStatusText(statusText),
      });

      if (response) {
        const replyMsg: AgentChatMessage = {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'model',
          text: response.reply,
          timestamp: response.answeredAt || new Date().toISOString(),
          agentId: targetAgent,
          actions: response.actions,
          selfRepair: response.selfRepair,
        };
        setThreads((prev) => ({
          ...prev,
          [targetAgent]: [...(prev[targetAgent] ?? []), replyMsg],
        }));
        if (response.actions && response.actions.length > 0) {
          void onDataMutated?.();
        }
      } else {
        const report = repairResult?.report ?? null;
        setRepairReport(report);
        setChatError(
          repairResult?.finalError ||
            report?.diagnosis ||
            'Unable to reach agent chat right now.'
        );
        setLastFailedTurn({
          agentId: targetAgent,
          text,
          attachments: attachmentsToSend,
          priorHistory,
          model: modelToUse,
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach agent chat right now.';
      setChatError(message);
      setLastFailedTurn({
        agentId: targetAgent,
        text,
        attachments: attachmentsToSend,
        priorHistory,
        model: modelToUse,
      });
    } finally {
      setRepairStatusText(null);
      setSending(false);
    }
  };

  const handleRetry = async () => {
    if (!lastFailedTurn || sending) return;
    const {
      agentId: targetAgent,
      text,
      attachments: failedAttachments,
      priorHistory,
      model: modelToUse,
    } = lastFailedTurn;
    setChatError(null);
    setRepairStatusText(null);
    setRepairReport(null);
    setSending(true);

    try {
      const { response, repairResult } = await sendAgentChatMessageWithSelfRepair({
        agentId: targetAgent,
        message: text,
        attachments: failedAttachments,
        history: priorHistory,
        allowWriteActions,
        model: modelToUse,
        onRepairProgress: (statusText) => setRepairStatusText(statusText),
      });

      if (response) {
        const replyMsg: AgentChatMessage = {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'model',
          text: response.reply,
          timestamp: response.answeredAt || new Date().toISOString(),
          agentId: targetAgent,
          actions: response.actions,
          selfRepair: response.selfRepair,
        };
        setThreads((prev) => ({
          ...prev,
          [targetAgent]: [...(prev[targetAgent] ?? []), replyMsg],
        }));
        setLastFailedTurn(null);
        if (response.actions && response.actions.length > 0) {
          void onDataMutated?.();
        }
      } else {
        const report = repairResult?.report ?? null;
        setRepairReport(report);
        setChatError(
          repairResult?.finalError ||
            report?.diagnosis ||
            'Unable to reach agent chat right now.'
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach agent chat right now.';
      setChatError(message);
    } finally {
      setRepairStatusText(null);
      setSending(false);
    }
  };

  const handleDeltaAction = async (deltaId: string, status: DeltaStatus) => {
    if (!onUpdateDeltaStatus || updatingDeltaId) return;
    setUpdatingDeltaId(deltaId);
    try {
      await onUpdateDeltaStatus(deltaId, status);
    } finally {
      setUpdatingDeltaId(null);
    }
  };

  const statusDotClass =
    activeStation?.status === 'Needs Triage'
      ? 'bg-rose-500'
      : activeStation?.status === 'New Deltas'
      ? 'bg-amber-400'
      : 'bg-emerald-400';

  const statusTextClass =
    activeStation?.status === 'Needs Triage'
      ? 'text-rose-400'
      : activeStation?.status === 'New Deltas'
      ? 'text-amber-300'
      : 'text-emerald-400';

  const isBubble = presentation === 'speech-bubble';

  return (
    <aside
      aria-label={`${activeProfile.name} ${isBubble ? 'Speech Bubble' : 'Chat Drawer'}`}
      className={
        isBubble
          ? 'relative z-10 w-full h-full rounded-[14px] overflow-hidden bg-slate-950 flex flex-col text-slate-100'
          : 'absolute inset-y-0 right-0 z-30 w-full sm:w-[410px] bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col text-slate-100'
      }
    >
      {/* Header */}
      <div
        className={`${
          isBubble ? 'px-3.5 py-2.5' : 'px-4 py-3'
        } border-b border-slate-800 bg-slate-900/95 flex items-start justify-between gap-2 shrink-0`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg border border-slate-700 bg-slate-800 flex items-center justify-center text-orange-400 shrink-0 mt-0.5">
            {AGENT_ICONS[agentId]}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-white truncate">
                {activeProfile.name}
              </h3>
              <span
                className={`inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide shrink-0 ${statusTextClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusDotClass}`} />
                {activeStation?.status || 'Online'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 truncate mt-0.5">
              {activeProfile.role}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onTogglePresentation && (
            <button
              type="button"
              onClick={onTogglePresentation}
              aria-label={isBubble ? 'Dock as side drawer' : 'Pop out as speech bubble'}
              title={isBubble ? 'Dock as side drawer' : 'Pop out as speech bubble'}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
            >
              {isBubble ? (
                <PanelRight className="w-3.5 h-3.5" />
              ) : (
                <MessageSquare className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close agent chat"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Model Selector & Controls Strip */}
      <div
        className={`${
          isBubble ? 'px-3 py-2 space-y-1.5' : 'px-3.5 py-2.5 space-y-2'
        } border-b border-slate-800 bg-slate-900/70 shrink-0`}
      >
        <div className="flex items-center gap-2">
          <label
            htmlFor="drawer-model-select"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 shrink-0"
          >
            <Cpu className="w-3.5 h-3.5 text-sky-400" />
            <span>Model</span>
          </label>
          <select
            id="drawer-model-select"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={sending}
            className="flex-1 min-w-0 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 text-slate-100 focus:outline-none focus:ring-1 focus:ring-sky-500"
          >
            {AGENT_MODEL_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label} ({opt.badge})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={sending}
            onClick={() =>
              void handleSend(
                'Analyze any CMMS data, sync, or monitor errors and repair them automatically.'
              )
            }
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-orange-500 hover:text-orange-300 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Wrench className="w-3 h-3" />
            <span>Self-Repair</span>
          </button>

          <button
            type="button"
            onClick={() => setAllowWriteActions((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap ${
              allowWriteActions
                ? 'border-emerald-800 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-950'
                : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
            }`}
          >
            {allowWriteActions ? (
              <ShieldCheck className="w-3 h-3" />
            ) : (
              <ShieldOff className="w-3 h-3" />
            )}
            <span>{allowWriteActions ? 'Edits On' : 'Read-Only'}</span>
          </button>

          {pendingDeltas.length > 0 && (
            <button
              type="button"
              onClick={() => setShowTriageQueue((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors whitespace-nowrap ${
                showTriageQueue
                  ? 'border-rose-600 bg-rose-950/70 text-rose-200'
                  : 'border-rose-800/80 bg-rose-950/40 text-rose-300 hover:bg-rose-950/60'
              }`}
            >
              <BellRing className="w-3 h-3" />
              <span>Triage ({pendingDeltas.length})</span>
              {showTriageQueue ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          )}

          {onOpenModule && activeProfile.moduleTarget && activeProfile.moduleLabel && (
            <button
              type="button"
              onClick={() =>
                onOpenModule(activeProfile.moduleTarget!, activeProfile.moduleSubTab)
              }
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <span>Module</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          )}

          {activeMessages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setThreads((prev) => ({ ...prev, [agentId]: [] }));
                setChatError(null);
                setRepairReport(null);
                setLastFailedTurn(null);
              }}
              className="ml-auto inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-700 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Expandable Pending Delta Triage Queue */}
      {showTriageQueue && (
        <div className="border-b border-slate-800 bg-slate-900/50 max-h-52 overflow-y-auto px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-rose-300">
              Pending Station Deltas ({pendingDeltas.length})
            </span>
            {pendingDeltas.length > 0 && (
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  const summaryLines = pendingDeltas
                    .slice(0, 4)
                    .map((d) => `- [${d.severity.toUpperCase()}] ${d.title}: ${d.summary}`)
                    .join('\n');
                  void handleSend(
                    `Please triage these pending delta alerts and recommend or apply fixes:\n${summaryLines}`
                  );
                }}
                className="text-[11px] font-semibold text-orange-400 hover:text-orange-300 whitespace-nowrap"
              >
                Ask Agent to Triage
              </button>
            )}
          </div>

          {pendingDeltas.length === 0 ? (
            <p className="text-xs text-slate-400 py-1">
              No unacknowledged deltas in this agent&apos;s queue.
            </p>
          ) : (
            <div className="space-y-1.5">
              {pendingDeltas.slice(0, 6).map((delta) => {
                const isBusy = updatingDeltaId === delta.id;
                return (
                  <div
                    key={delta.id}
                    className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <AlertTriangle
                          className={`w-3.5 h-3.5 shrink-0 ${
                            delta.severity === 'critical'
                              ? 'text-rose-400'
                              : delta.severity === 'warning'
                              ? 'text-amber-400'
                              : 'text-sky-400'
                          }`}
                        />
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {delta.title}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {formatMessageTime(delta.detectedAt)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-2">
                      {delta.summary}
                    </p>
                    {onUpdateDeltaStatus && (
                      <div className="flex items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeltaAction(delta.id, 'acknowledged')}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" />
                          <span>Acknowledge</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeltaAction(delta.id, 'resolved')}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border border-emerald-800 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-950 disabled:opacity-50"
                        >
                          <CheckCheck className="w-3 h-3" />
                          <span>Resolve</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Messages Feed */}
      <div
        className={`flex-1 min-h-0 overflow-y-auto ${
          isBubble ? 'p-3 space-y-2.5' : 'p-3.5 space-y-3'
        } bg-slate-950`}
      >
        {activeMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-2 py-2">
            <div className="w-9 h-9 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-center text-orange-400 mb-2">
              {AGENT_ICONS[agentId]}
            </div>
            <p className="text-xs sm:text-sm font-semibold text-white">
              {activeProfile.shortName} is listening
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
              Ask about live TRISTELLAR CMMS data or pending deltas.
            </p>
            <div className="mt-3 flex flex-col gap-1.5 w-full">
              {activeProfile.starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(prompt)}
                  className="text-left px-2.5 py-1.5 text-[11px] rounded-lg border border-slate-800 bg-slate-900 text-slate-200 hover:border-orange-500/70 hover:text-orange-200 transition-colors disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {activeMessages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex items-start gap-2 ${
                    isUser ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {!isUser && (
                    <div className="w-6 h-6 rounded-md border border-slate-700 bg-slate-900 flex items-center justify-center text-orange-400 shrink-0 mt-0.5">
                      {AGENT_ICONS[agentId]}
                    </div>
                  )}
                  <div
                    className={`max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed ${
                      isUser
                        ? 'rounded-tr-sm bg-orange-600 text-white'
                        : 'rounded-tl-sm bg-slate-900 border border-slate-800 text-slate-200'
                    }`}
                  >
                    <div
                      className={`flex items-center justify-between gap-3 text-[10px] mb-1 ${
                        isUser ? 'text-orange-100' : 'text-slate-400'
                      }`}
                    >
                      <span className="font-semibold">
                        {isUser ? operatorName || 'Operator' : activeProfile.shortName}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatMessageTime(msg.timestamp)}
                      </span>
                    </div>
                    {isUser ? (
                      <div className="space-y-1.5">
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {msg.attachments.map((att) => (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => setLightboxImage(att)}
                                title={att.name || 'Click to inspect photo'}
                                className="group relative rounded-lg overflow-hidden border border-orange-300/40 bg-black/25 focus:outline-none focus:ring-2 focus:ring-white/60"
                              >
                                <img
                                  src={att.previewUrl}
                                  alt={att.name || 'Attached photo'}
                                  className="h-16 w-20 object-cover group-hover:opacity-90 transition-opacity"
                                />
                              </button>
                            ))}
                          </div>
                        )}
                        {msg.text ? (
                          <div className="whitespace-pre-wrap break-words">{msg.text}</div>
                        ) : (
                          <div className="italic opacity-80 text-[11px]">
                            Attached photo for inspection
                          </div>
                        )}
                      </div>
                    ) : (
                      renderFormattedChatText(msg.text)
                    )}
                    {!isUser && msg.selfRepair?.repaired && (
                      <div className="mt-2 pt-2 border-t border-slate-800">
                        <div className="flex items-start gap-1.5 rounded-lg bg-amber-950/40 border border-amber-800 px-2 py-1.5 text-[11px] text-amber-200">
                          <Wrench className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                          <div className="min-w-0">
                            <div className="font-semibold">
                              Auto-Repaired ({msg.selfRepair.errorCategory.replace('_', ' ')})
                            </div>
                            <div className="text-amber-300">{msg.selfRepair.fixApplied}</div>
                          </div>
                        </div>
                      </div>
                    )}
                    {!isUser && msg.actions && msg.actions.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-slate-800 space-y-1">
                        {msg.actions.map((act, idx) => (
                          <div
                            key={`${act.tool}-${idx}`}
                            className="flex items-start gap-1.5 rounded-lg bg-emerald-950/40 border border-emerald-800 px-2 py-1.5 text-[11px] text-emerald-200"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
                            <div className="min-w-0">
                              <div className="font-medium">{act.summary}</div>
                              {act.items && act.items.length > 0 && (
                                <div className="font-mono text-[10px] text-emerald-300 mt-0.5 break-all">
                                  {act.items.join(', ')}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {isUser && (
                    <div className="w-6 h-6 rounded-md border border-slate-700 bg-slate-800 flex items-center justify-center text-slate-300 shrink-0 mt-0.5">
                      <User className="w-3.5 h-3.5" />
                    </div>
                  )}
                </div>
              );
            })}
            {sending && (
              <div className="flex items-start gap-2 justify-start">
                <div className="w-6 h-6 rounded-md border border-slate-700 bg-slate-900 flex items-center justify-center text-orange-400 shrink-0 mt-0.5">
                  {AGENT_ICONS[agentId]}
                </div>
                <div className="rounded-xl px-3 py-2 text-xs bg-slate-900 border border-slate-800 text-slate-300 flex items-center gap-2">
                  <Wrench className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>
                    {repairStatusText || 'Querying live CMMS snapshot and composing reply...'}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Error & Self-Repair Banner */}
      {chatError && (
        <div className="mx-3.5 mb-2 px-3 py-2 rounded-lg border border-rose-800 bg-rose-950/50 text-xs text-rose-200 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
              <span className="break-words">{chatError}</span>
            </div>
            {lastFailedTurn?.agentId === agentId && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleRetry()}
                className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border border-rose-700 bg-slate-900 text-rose-200 hover:bg-rose-900/50 shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${sending ? 'animate-spin' : ''}`} />
                <span>Retry</span>
              </button>
            )}
          </div>

          {(repairReport?.errorCategory === 'routing' ||
            repairReport?.errorCategory === 'configuration' ||
            chatError.toLowerCase().includes('static host') ||
            chatError.toLowerCase().includes('hosted server url')) && (
            <div className="flex items-center gap-1.5 pt-1 border-t border-rose-800/80">
              <input
                type="url"
                value={backendUrlDraft}
                onChange={(e) => setBackendUrlDraft(e.target.value)}
                disabled={sending}
                placeholder="Hosted Backend URL (e.g. https://...)"
                className="flex-1 min-w-0 px-2 py-1 text-[11px] rounded border border-rose-800 bg-slate-950 text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                disabled={sending || !backendUrlDraft.trim()}
                onClick={() => {
                  const saved = saveApiBaseUrl(backendUrlDraft);
                  setBackendUrlDraft(saved);
                  if (lastFailedTurn?.agentId === agentId) {
                    void handleRetry();
                  } else {
                    setChatError(null);
                  }
                }}
                className="px-2 py-1 text-[11px] font-semibold rounded bg-orange-600 text-white hover:bg-orange-700 shrink-0"
              >
                Save
              </button>
            </div>
          )}
        </div>
      )}

      {/* Pending Photo Previews + Prompt Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
            void appendImageFiles(e.dataTransfer.files);
          }
        }}
        className={`${
          isBubble ? 'p-2.5' : 'p-3'
        } border-t border-slate-800 bg-slate-900 space-y-2 shrink-0`}
      >
        {pendingAttachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
            {pendingAttachments.map((att) => (
              <div
                key={att.id}
                className="relative group rounded-lg border border-slate-700 overflow-hidden bg-slate-800"
              >
                <button
                  type="button"
                  onClick={() => setLightboxImage(att)}
                  className="block focus:outline-none"
                  title={att.name || 'Preview photo'}
                >
                  <img
                    src={att.previewUrl}
                    alt={att.name || 'Attached photo preview'}
                    className="w-12 h-12 object-cover"
                  />
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() =>
                    setPendingAttachments((prev) =>
                      prev.filter((item) => item.id !== att.id)
                    )
                  }
                  aria-label="Remove attached photo"
                  className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-slate-950/85 text-white hover:bg-rose-600 transition-colors"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
            <span className="text-[10px] text-slate-400">
              {pendingAttachments.length}/{MAX_CHAT_IMAGE_ATTACHMENTS}
            </span>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              void appendImageFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        <div className="flex items-end gap-1.5">
          <div className="flex items-center gap-1 shrink-0 pb-0.5">
            <button
              type="button"
              disabled={sending || pendingAttachments.length >= MAX_CHAT_IMAGE_ATTACHMENTS}
              onClick={() => fileInputRef.current?.click()}
              title="Upload photo"
              aria-label="Upload photo"
              className="p-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-orange-400 hover:border-orange-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              <ImagePlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={sending || pendingAttachments.length >= MAX_CHAT_IMAGE_ATTACHMENTS}
              onClick={() => setCameraOpen(true)}
              title="Capture photo with camera"
              aria-label="Capture photo with camera"
              className="p-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-orange-400 hover:border-orange-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          </div>

          <textarea
            ref={inputRef}
            rows={isBubble ? 1 : 2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            onPaste={handlePaste}
            disabled={sending}
            placeholder={`Message ${activeProfile.shortName} or attach photo...`}
            className="flex-1 resize-none px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-950 text-white placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-orange-500 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || (!draft.trim() && pendingAttachments.length === 0)}
            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-xl bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? '...' : 'Send'}</span>
          </button>
        </div>
      </form>

      <CameraCaptureOverlay
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={handleAttachmentCaptured}
      />

      {lightboxImage && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-stone-950/85 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect attached photo"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-3xl max-h-[85vh] rounded-xl overflow-hidden border border-slate-700 bg-black shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              aria-label="Close photo preview"
              className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/85 text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxImage.previewUrl}
              alt={lightboxImage.name || 'Attached photo'}
              className="max-w-full max-h-[80vh] object-contain"
            />
            {lightboxImage.name && (
              <div className="px-3 py-2 text-xs text-slate-300 bg-slate-950/90 border-t border-slate-800">
                {lightboxImage.name}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
