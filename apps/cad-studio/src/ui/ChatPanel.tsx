// Modeling by chat: the transcript (messages, compact tool calls), the input, and the turn's live
// preview. Turns run on the chat server (the claude CLI with the studio's tools); the part changes here
// only through `onCommit`, once per turn, so one undo takes a turn back. O17: the messages are the AI SDK's (useChat,
// chat/useStudioChat), each part drawn by the chat's components (components/ai).
import { Fragment, Suspense, lazy, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult, EvalResult } from '@barocss/cad-model/engine/evaluate';
import type { NameSelection } from '@barocss/cad-model/chat/tools';
import type { PersonRowFiles } from '@barocss/cad-model/engine/rowFiles';
import type { Merged } from '@barocss/cad-model/chat/merge';
import type { Proposal } from '@barocss/cad-model/engine/schema/proposals';
import { ACCEPT, imageUrl, prepareImage, type ChatImage } from '../chat/images';
import { useStudioChat } from '../chat/useStudioChat';
import { AUTONOMY_MODES, autonomyModeOf } from '../app/autonomyModes';
import { START_CHAT_COMMAND } from '../chat/client';
import type { AiRuntimeController } from '../chat/useAiRuntime';
import { AiRuntimePopover } from './AiRuntimePopover';
import type { StudioChatModeGuidance, StudioTurnContext } from '../chat/studioTurnContext';
import type { ViewportSnapshotCaptureResult } from '../chat/viewportSnapshot';
import { useBrowserPartSummary, type BrowserPartSummarySource } from '../chat/useBrowserPartSummary';
import { useBrowserPartProposal, type BrowserPartProposalSource } from '../chat/useBrowserPartProposal';
import { compactLocalPaths } from '../chat/localPathDisplay';
import type { StudioMessage } from '../chat/transport';
import { isLocalTaskRunHost, type SavedTaskRunPlan, type TaskRunChatOutput, type TaskRunCheckpointRequest, type TaskRunFindingSelection, type TaskRunLaunch, type TaskRunReplanSelection, type TaskRunReviewRequest, type TaskRunStatus } from '../chat/taskRunOffer';
const TaskRunApprovalHistory = lazy(() => import('./TaskRunApprovalHistory').then(m => ({ default: m.TaskRunApprovalHistory })));
import { ChatIntegrationsPopover } from './ChatIntegrationsPopover';
import type { RequirementEvidence } from '@barocss/cad-model/chat/requirementEvidence';
import type { WorkingApprovalChecks } from '../files/workingApprovalChecks';
import type { CheckpointReview } from '../files/taskCheckpoint';
import { Message } from '@/components/ai/message';
import { Button } from '@/components/ui/button';
import { Tool } from '@/components/ai/tool';
import { ProposalLink } from '@/components/ai/proposal';
import { Reasoning } from '@/components/ai/reasoning';
import { Icon } from './atoms';
import { isVariantExplorerPrompt } from '../state/useVariantExplorer';
import {
  createQueuedTurn,
  enqueueTurn,
  formatQueueSummary,
  popNextQueuedTurn,
  prependSteerTurn,
  removeQueuedTurn,
  type QueuedChatTurn,
} from '../chat/chatQueue';
import { InfoTip } from './InfoTip';
import { LocalParametricCopilotPane } from './LocalParametricCopilotPane';
import { cadContractAttrs } from './cadContract';
import './chat.css';

import { NativeSelect } from '@/components/ui/native-select';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface ChatOutboxMessage {
  id: number;
  text: string;
  includeViewport?: boolean;
  chips?: readonly { kind: 'face' | 'edge' | 'body'; name: string }[];
}

/** A call as the transcript names it: the tool and its action (`features.command`), O105. */
const toolLabel = (name: string, input: unknown) => { const a = input && typeof input === 'object' ? (input as { action?: unknown }).action : undefined; return typeof a === 'string' ? `${name}.${a}` : name; };

export interface ChatPanelProps {
  browserSummary?: BrowserPartSummarySource;
  browserProposal?: BrowserPartProposalSource;
  approvalAttachment?: import('../chat/useApprovalEvidenceAttachment').ApprovalEvidenceAttachment;
  onClearApprovalAttachment?(attachment: NonNullable<ChatPanelProps['approvalAttachment']>): void;
  faceDiagnosis?: import('../chat/useFaceDiagnosisAttachment').FaceDiagnosisAttachment;
  onClearFaceDiagnosis?(attachment: NonNullable<ChatPanelProps['faceDiagnosis']>): void;
  /** The part a new turn starts from (the evaluated document). */
  base(): StudioDoc;
  /** The bodies of a document the turn has built so far (for the preview), or null. */
  evaluate(doc: StudioDoc): Promise<BodyResult[] | null>;
  /** Why chat cannot start now (optional hard block), or null. */
  blocked: string | null;
  /** Mode-aware guidance & permissions (sketch, drawing, render, or open command HUD). */
  modeGuidance?: StudioChatModeGuidance;
  /** Live studio state envelope collected on each turn. */
  studioContext?(): StudioTurnContext;
  /** On-demand live viewport PNG capture (opt-in per turn). */
  captureViewport?(): Promise<ViewportSnapshotCaptureResult>;
  onPreview(bodies: BodyResult[] | null, doc?: StudioDoc | null): void;
  /** The whole evaluation of a document (the merge of a turn onto edits made during it checks each step, O133). */
  check(doc: StudioDoc): Promise<EvalResult | null>;
  /** The turn's part, once; `merged`: it was merged onto edits the person made while it ran (O133). */
  onCommit(doc: StudioDoc, selection?: NameSelection, merged?: Merged): void;
  /** What is selected in the viewport, by name: offered as context chips for the next message (A4.3). */
  context: { kind: 'face' | 'edge' | 'body'; name: string }[];
  /** A turn that only selected (the part unchanged). */
  onSelect(selection: NameSelection): void;
  onClose(): void;
  /** Current conversation authority, held by the host for explicit proposal replay. */
  onRowFiles?(files: PersonRowFiles | undefined): void;
  /** A message the studio sends as the user's (the Specify panel's answers, A6.2, or Spatial Pin prompt): sent once, when the chat is free. */
  outbox?: ChatOutboxMessage | null;
  /** CG6: the project's version log for a turn (storage/useProject: its index and the documents the turn needs), and the turn's brought back. */
  versions?: import('../storage/useProject').ProjectActions['chat'];
  onOutboxSent?(id: number): void;
  taskRun?: {
    reopened?: TaskRunLaunch;
    decided?: TaskRunStatus;
    sourceKey(): string | undefined;
    export(plan: SavedTaskRunPlan): Promise<void>;
    start(plan: SavedTaskRunPlan, onAdmitted?: (run: TaskRunLaunch) => void): Promise<TaskRunLaunch | undefined>;
    stop(run: TaskRunStatus, reopened: boolean): Promise<TaskRunStatus>;
    refresh(run: TaskRunStatus): Promise<TaskRunStatus>;
    rebuild(run: TaskRunStatus, taskId: string, attemptId: string): Promise<TaskRunStatus>;
    observe(status: TaskRunStatus): void;
    openBaseline(status: TaskRunStatus): Promise<void>;
    openCheckpoint(status: TaskRunStatus): Promise<void>;
    workingVersion: object;
    prepareTaskReplacement(selection: TaskRunReplanSelection): Promise<SavedTaskRunPlan | undefined>;
    prepareWorkingRepair(review: CheckpointReview, report: RequirementEvidence, version: object, current: () => boolean): Promise<SavedTaskRunPlan | undefined>;
    checkWorkingApproval(review: CheckpointReview, current: () => boolean): Promise<WorkingApprovalChecks | undefined>;
    readApproval(request: TaskRunCheckpointRequest, current: () => boolean): Promise<CheckpointReview | undefined>;
    review(candidate: Omit<TaskRunReviewRequest, 'baselineDigest'>, companion?: Omit<TaskRunReviewRequest, 'baselineDigest'>): Promise<void>;
    modelViewBlocked: boolean;
  };
  /** The document a turn runs on (an edited part, roadmap 10 ⑧, is another from the assembly): a turn that ends on a different one is dropped, not merged. */
  scope?: object | null;
  /** Whether a turn is running (the studio does not swap the document under one). */
  onRunning?(running: boolean): void;
  /** Shared 3-mode AI runtime controller (Trial / BYOK / Local MCP / Offline). */
  runtime?: AiRuntimeController;
  /** The document's proposals, for a `propose` call's linked card (O17), and how they are decided (as the Proposals list). */
  proposals?: readonly Proposal[];
  proposalStale?(p: Proposal): boolean;
  proposalBusy?: boolean;
  onAcceptProposal?(p: Proposal): void;
  onRejectProposal?(p: Proposal): void;
  /** Whether the document has an undoable step (for 1-click Undo turn after direct AI apply). */
  canUndo?: boolean;
  /** Revert the most recent committed step (one AI turn). */
  onUndo?(): void;
  /** Open the Generative Variant Explorer overlay when user asks for alternatives or clicks the trigger (#937). */
  onExploreVariants?(prompt?: string): void;
}

const brief = (input: unknown) => {
  const s = JSON.stringify(input ?? {}, (_, value) => typeof value === 'string' ? compactLocalPaths(value) : value);
  return s.length > 140 ? s.slice(0, 137) + '…' : s;
};

interface RunStatuses {
  current: ReadonlyMap<string, TaskRunStatus>;
  remember(status: TaskRunStatus): void;
  selectFinding?: (selection: TaskRunFindingSelection) => void;
}

export function ChatPanel(props: ChatPanelProps) {
  const chat = useStudioChat(props), { status, runtime, autonomy, messages, running } = chat;
  const [runtimePopoverOpen, setRuntimePopoverOpen] = useState(false);
  const browserSummary = useBrowserPartSummary(props.browserSummary);
  const browserProposal = useBrowserPartProposal(props.browserSummary, props.browserProposal, !!browserSummary?.enabled);
  useEffect(() => { props.onRunning?.(running); return () => props.onRunning?.(false); }, [running]);
  const [text, setText] = useState('');
  const [queue, setQueue] = useState<QueuedChatTurn[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const drainingQueue = useRef(false);
  const [copilotMode, setCopilotMode] = useState<'agent' | 'instant'>('agent');
  const [taskFinding, setTaskFinding] = useState<TaskRunFindingSelection>();
  const [runStatuses, setRunStatuses] = useState<ReadonlyMap<string, TaskRunStatus>>(() => new Map());
  const runStatusesNow = useRef(runStatuses);
  const rememberRunStatus = (snapshot: TaskRunStatus) => {
    const prior = runStatusesNow.current.get(snapshot.runId);
    if (prior && (prior.runKey !== snapshot.runKey || prior.revision >= snapshot.revision)) return;
    const { runKey, runId, phase, revision, baselineDigest, checkpoint, approvals, tasks, replacement } = snapshot;
    const status = { runKey, runId, phase, revision, baselineDigest, checkpoint, approvals, tasks, replacement };
    const next = new Map(runStatusesNow.current).set(runId, status);
    runStatusesNow.current = next;
    setRunStatuses(next);
    props.taskRun?.observe(status);
  };
  const statuses: RunStatuses = { current: runStatuses, remember: rememberRunStatus,
    selectFinding: status?.enabled && isLocalTaskRunHost(window.location.hostname) ? setTaskFinding : undefined };
  const receiveDecision = useEffectEvent((decided: TaskRunStatus) => rememberRunStatus(decided));
  const decision = props.taskRun?.decided;
  useEffect(() => { if (decision) receiveDecision(decision); }, [decision]);
  /** Images attached to the next message. */
  const [images, setImages] = useState<ChatImage[]>([]);
  const [includeViewport, setIncludeViewport] = useState(false);
  const imageDraftGeneration = useRef(0);
  const [rowFiles, setRowFiles] = useState<{ name: string; text: string }[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  /** Context chips the user removed (by name), until the selection changes. */
  const [dropped, setDropped] = useState<string[]>([]);
  const contextKey = props.context.map(c => c.name).join(' ');
  useEffect(() => { setDropped([]); }, [contextKey]);
  const chips = props.context.filter(c => !dropped.includes(c.name));

  // (The studio's message as the user's — the Specify panel's answers or Spatial Pin prompt — once the chat is free.)
  useEffect(() => {
    const o = props.outbox; if (!o || running || !status?.enabled || props.blocked) return;
    props.onOutboxSent?.(o.id);
    if (isVariantExplorerPrompt(o.text)) props.onExploreVariants?.(o.text);
    const mergedChips = o.chips?.length
      ? [...chips, ...o.chips.filter(c => !chips.some(existing => existing.kind === c.kind && existing.name === c.name))]
      : chips;
    void chat.send(o.text, [], [], mergedChips, { includeViewport: o.includeViewport });
  }, [props.outbox?.id, running, status?.enabled, props.blocked]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [messages]);

  const attach = async (files: Iterable<File>) => {
    const draft = imageDraftGeneration.current;
    for (const file of files) {
      if (/\.json$/i.test(file.name)) {
        try {
          if (file.size > 262144) throw new Error('Row JSON files must be at most 256 KiB.');
          const text = await file.text(); JSON.parse(text);
          setRowFiles(list => [...list, { name: file.name, text }]);
        } catch (e) { chat.notice(e instanceof Error ? e.message : String(e)); }
        continue;
      }
      if (!file.type.startsWith('image/')) continue;
      try {
        const img = await prepareImage(file);
        if (draft !== imageDraftGeneration.current) return;
        setImages(list => list.length >= 4 ? list : [...list, img]);
      } catch (e) {
        if (draft !== imageDraftGeneration.current) return;
        chat.notice(e instanceof Error ? e.message : String(e));
      }
    }
  };
  const hasDraft = Boolean(text.trim() || images.length || rowFiles.length || includeViewport);

  const captureDraftAsQueuedTurn = (): QueuedChatTurn | null => {
    if (!status?.enabled || props.blocked || !hasDraft) return null;
    const limit = chat.imageLimitNotice(images.length);
    if (limit) { chat.notice(limit); return null; }
    const item = createQueuedTurn({
      text,
      images,
      rowFiles,
      chips,
      includeViewport,
    });
    setText(''); setImages([]); setRowFiles([]); setIncludeViewport(false);
    return item;
  };

  const dispatchQueuedItem = (item: QueuedChatTurn) => {
    if (isVariantExplorerPrompt(item.text)) props.onExploreVariants?.(item.text);
    void chat.send(item.text, [...item.images], [...item.rowFiles], [...item.chips], {
      includeViewport: item.includeViewport,
    });
  };

  // Auto-drain pending queue items sequentially whenever the active turn settles (unless paused via manual Stop).
  useEffect(() => {
    if (running || queuePaused || !queue.length || !status?.enabled || props.blocked || drainingQueue.current) return;
    const { next, rest } = popNextQueuedTurn(queue);
    if (!next) return;
    drainingQueue.current = true;
    setQueue(rest);
    if (isVariantExplorerPrompt(next.text)) props.onExploreVariants?.(next.text);
    void chat.send(next.text, [...next.images], [...next.rowFiles], [...next.chips], {
      includeViewport: next.includeViewport,
    }).finally(() => {
      drainingQueue.current = false;
    });
  }, [running, queuePaused, queue, status?.enabled, props.blocked]);

  const send = () => {
    if (!status?.enabled || props.blocked || !hasDraft) return;
    if (running) {
      const item = captureDraftAsQueuedTurn();
      if (!item) return;
      setQueuePaused(false);
      setQueue(prev => enqueueTurn(prev, item));
      return;
    }
    const limit = chat.imageLimitNotice(images.length);
    if (limit) { chat.notice(limit); return; }
    const typed = text, attached = images, rows = rowFiles, withViewport = includeViewport;
    if (isVariantExplorerPrompt(typed)) props.onExploreVariants?.(typed);
    const approval = props.approvalAttachment, faceDiagnosis = props.faceDiagnosis;
    setQueuePaused(false);
    void chat.send(typed, attached, rows, chips, { taskFinding, approval, faceDiagnosis, includeViewport: withViewport, onAdmitted: () => {
      setText(''); setImages([]); setRowFiles([]); setIncludeViewport(false);
    } }).then(sent => {
      if (sent && taskFinding) setTaskFinding(current => current === taskFinding ? undefined : current);
      if (sent && approval) props.onClearApprovalAttachment?.(approval);
      if (sent && faceDiagnosis) props.onClearFaceDiagnosis?.(faceDiagnosis);
    });
  };

  /** Interrupt the active turn (keeping geometry built so far) and immediately run the current draft or queued item next. */
  const steer = (existing?: QueuedChatTurn) => {
    if (!status?.enabled || props.blocked) return;
    const item = existing ?? captureDraftAsQueuedTurn();
    if (!item) return;
    if (!running) {
      if (existing) setQueue(prev => removeQueuedTurn(prev, existing.id));
      setQueuePaused(false);
      dispatchQueuedItem(item);
      return;
    }
    setQueuePaused(false);
    setQueue(prev => prependSteerTurn(prev, item));
    chat.stop();
  };

  const stopActiveTurn = () => {
    if (queue.length > 0) setQueuePaused(true);
    chat.stop();
  };

  const editQueued = (item: QueuedChatTurn) => {
    setQueue(prev => removeQueuedTurn(prev, item.id));
    setText(prev => (prev.trim() ? `${item.text}\n${prev}` : item.text));
    if (item.images.length) setImages(prev => [...item.images, ...prev].slice(0, 4));
    if (item.rowFiles.length) setRowFiles(prev => [...item.rowFiles, ...prev]);
    if (item.includeViewport) setIncludeViewport(true);
  };

  const newConversation = () => {
    imageDraftGeneration.current++;
    setImages([]);
    setIncludeViewport(false);
    setRowFiles([]);
    setQueue([]);
    setQueuePaused(false);
    setTaskFinding(undefined);
    if (props.approvalAttachment) props.onClearApprovalAttachment?.(props.approvalAttachment);
    if (props.faceDiagnosis) props.onClearFaceDiagnosis?.(props.faceDiagnosis);
    chat.reset();
  };

  const enabled = !!status?.enabled;
  const activeMode: 'agent' | 'instant' = copilotMode === 'instant' ? 'instant' : 'agent';
  const latestAssistant = running ? [...messages].reverse().find(m => m.role === 'assistant') : undefined;
  const activeStepCount = latestAssistant ? latestAssistant.parts.filter(p => p.type === 'dynamic-tool').length : 0;
  return (
    <aside className="card chat" aria-label="Chat"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); if (enabled) void attach(e.dataTransfer.files); }}>
      <div className="card-title">CHAT
        <Button
          type="button"
          size="xs"
          variant={activeMode === 'instant' ? 'secondary' : 'outline'}
          data-instant-copilot-toggle="true"
          onClick={() => setCopilotMode(m => (m === 'instant' ? 'agent' : 'instant'))}
        >
          {activeMode === 'instant' ? 'Agent Chat' : 'Instant CAD'}
        </Button>
        <AiRuntimePopover
          settings={runtime.settings}
          resolved={runtime.resolved}
          probingLocal={runtime.probingLocal}
          compact
          open={runtimePopoverOpen}
          onOpenChange={setRuntimePopoverOpen}
          onUpdateSettings={runtime.updateSettings}
          onRefreshLocal={() => { void runtime.refreshLocalStatus(); }}
        />
        <span className="grow" />
        <ChatIntegrationsPopover browserSummary={browserSummary} browserProposal={browserProposal} />
        <NativeSelect className="chat-autonomy" aria-label="Autonomy" title={autonomyModeOf(autonomy).tooltip} value={autonomy} disabled={running}
          onChange={e => {
            browserProposal?.revoke();
            chat.setAutonomy(Number(e.currentTarget.value));
          }}>
          {AUTONOMY_MODES.map(mode => <option key={mode.level} value={mode.level} title={mode.tooltip}>{mode.label}</option>)}</NativeSelect>
        {props.onExploreVariants && (
          <button
            className="tool small"
            aria-label="Explore design variants"
            title="Compare parametric design variants in parallel"
            onClick={() => props.onExploreVariants?.(text.trim() || undefined)}
          >
            <Icon name="widgets" small />
          </button>
        )}
        <button className="tool small" aria-label="New conversation" title="New conversation" disabled={running || !messages.length} onClick={newConversation}><Icon name="restart_alt" small /></button>
        <button className="tool small" aria-label="Close chat" title="Close" onClick={props.onClose}><Icon name="close" small /></button>
      </div>
      {activeMode === 'instant' ? (
        <LocalParametricCopilotPane
          docParameters={props.browserSummary?.doc.parameters}
          onCommit={nextDoc => props.onCommit(nextDoc)}
        />
      ) : (
        <>
          <div className="chat-log" ref={log} aria-live="polite">
            {(browserSummary?.failed || browserProposal?.failed) && <div className="chat-msg notice" role="status">Browser tools are unavailable.</div>}
            {status && !enabled && <div className="chat-setup" role="note">
              <b>External Agent Chat is off.</b>
              {status.reason ? <span>{status.reason}</span> : (
                <span>Use the built-in Instant CAD Parametric Copilot right now, or connect BYOK / Cloud Trial.</span>
              )}
              <div className="chat-setup-actions">
                <Button type="button" size="xs" variant="default" onClick={() => setCopilotMode('instant')}>
                  Open Instant CAD Copilot
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={() => setRuntimePopoverOpen(true)}>
                  BYOK / Cloud Trial
                </Button>
                <Button type="button" size="xs" variant="outline" disabled={runtime.probingLocal} onClick={() => { void runtime.refreshLocalStatus(); }}>
                  {runtime.probingLocal ? 'Checking…' : 'Recheck MCP'}
                </Button>
              </div>
              {!status.reason && (
                <details className="small muted" style={{ marginTop: 4 }}>
                  <summary style={{ cursor: 'pointer' }}>Local MCP / CLI setup</summary>
                  <code style={{ display: 'block', marginTop: 4 }}>{START_CHAT_COMMAND}</code>
                </details>
              )}
            </div>}
        {enabled && !messages.length && !props.taskRun?.reopened && (
          <div className="chat-empty-hero" {...cadContractAttrs({ status: 'empty' })}>
            <div className="chat-empty-head">
              <span className="chat-empty-badge">Claude CAD Agent</span>
              <InfoTip title="Saved with part" desc="Chat history is saved inside the .bcad file." auditId="chat-history-note" />
            </div>
            <p className="chat-empty-desc">Describe a part or change, or drop a sketch/photo.</p>
            <div className="chat-empty-starters" aria-label="Agent starter prompts">
              {[
                '자동차 직렬 4기통 엔진 외형 모델링 해줘',
                'M6 볼트 4개 CNC 알루미늄 베어링 플랜지 만들어줘',
                '현재 파트에 R2 필렛을 추가하고 DFM 점검해줘',
              ].map(sample => (
                <button
                  key={sample}
                  type="button"
                  className="chat-starter-pill"
                  onClick={() => setText(sample)}
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        )}
        {props.taskRun?.reopened && <section className="chat-tool" aria-label="Reopened task run">
          <TaskRunCards key={props.taskRun.reopened.runId} initialRun={props.taskRun.reopened} actions={props.taskRun}
            blocked={running || !!props.blocked} statuses={statuses} />
        </section>}
        {messages.map((m, mi) => m.role === 'user'
          ? <Message key={m.id} from="user">
              {m.parts.some(p => p.type === 'file') && <div className="chat-thumbs">{m.parts.map((p, k) => p.type === 'file' ? <img key={k} src={p.url} alt={p.filename ?? 'image'} title={p.filename} /> : null)}</div>}
              {compactLocalPaths(m.parts.map(p => p.type === 'text' ? p.text : '').join(''))}</Message>
          : <Fragment key={m.id}>{m.parts.map((p, k) => (
              <ChatPart
                key={k}
                part={p}
                {...props}
                taskRunBlocked={running || !!props.blocked}
                runStatuses={statuses}
                onContinue={mi === messages.length - 1 && !running && enabled && !props.blocked
                  ? () => { void chat.send('Continue from where you stopped and finish the remaining work.', [], [], chips); }
                  : undefined}
              />
            ))}</Fragment>)}
        {running && (
          <div className="chat-msg notice busy chat-live-status" role="status" data-chat-live-status="true">
            <span className="chat-live-dot" aria-hidden="true" />
            <span>
              {chat.livePreviewBodies !== null
                ? `Building live · ${activeStepCount || 1} step${activeStepCount === 1 ? '' : 's'} · ${chat.livePreviewBodies} ${chat.livePreviewBodies === 1 ? 'body' : 'bodies'}`
                : activeStepCount > 0
                  ? `Working… · ${activeStepCount} step${activeStepCount === 1 ? '' : 's'}`
                  : 'Working…'}
            </span>
          </div>
        )}
        {!running && chat.lastDirectApply && (
          <div className="chat-applied-bar" role="status" data-chat-applied-bar="true">
            <span className="chat-applied-label">
              {chat.lastDirectApply.undone
                ? 'Reverted last AI turn'
                : `Applied live to 3D · ${chat.lastDirectApply.summary}`}
            </span>
            {!chat.lastDirectApply.undone && props.onUndo && (
              <button
                type="button"
                className="chat-undo-turn-btn"
                data-chat-undo-turn="true"
                disabled={props.canUndo === false}
                onClick={() => {
                  props.onUndo?.();
                  chat.markDirectApplyUndone();
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </div>
      {!!rowFiles.length && <div className="chat-thumbs pending" aria-label="Attached row files">{rowFiles.map((file, index) => <span key={index}>{file.name}<ToolIconButton type="button" size="tiny" aria-label={`Remove row file ${index + 1}`} onClick={() => setRowFiles(list => list.filter((_, k) => k !== index))}><Icon name="close" small /></ToolIconButton></span>)}</div>}
      {!!images.length && <div className="chat-thumbs pending" aria-label="Attached images">{images.map((img, k) => <span key={k} className="chat-thumb">
        <img src={imageUrl(img)} alt={img.name} title={`${img.name} · ${img.width}×${img.height}`} />
        <button type="button" aria-label={`Remove ${img.name}`} onClick={() => setImages(list => list.filter((_, j) => j !== k))}><Icon name="close" small /></button></span>)}</div>}
      {taskFinding && <div className="chat-chips" aria-label="Task evidence for next message">
        <span className="chat-chip">Failed check · {taskFinding.taskId}
          <button type="button" aria-label="Remove task evidence" onClick={() => setTaskFinding(undefined)}>×</button>
        </span>
      </div>}
      {props.approvalAttachment && <div className="chat-chips" aria-label="Approval evidence for next message">
        <span className="chat-chip">Saved {props.approvalAttachment.kind} · {props.approvalAttachment.part}
          <button type="button" aria-label="Remove approval evidence" onClick={() => {
            if (props.approvalAttachment) props.onClearApprovalAttachment?.(props.approvalAttachment);
          }}>×</button>
        </span>
      </div>}
      {props.faceDiagnosis && <div className="chat-chips" aria-label="Face diagnosis for next message">
        <span className="chat-chip">{props.faceDiagnosis.selection.part} · {props.faceDiagnosis.selection.requirement} · {props.faceDiagnosis.selection.face}
          <button type="button" aria-label="Remove face diagnosis" onClick={() => {
            if (props.faceDiagnosis) props.onClearFaceDiagnosis?.(props.faceDiagnosis);
          }}>×</button>
        </span>
      </div>}
      {props.modeGuidance?.banner && <div className="chat-msg notice" role="status" data-chat-mode={props.modeGuidance.mode} data-chat-permissions={props.modeGuidance.permissions} {...cadContractAttrs({ status: 'ready', scope: props.modeGuidance.mode })}>{props.modeGuidance.banner}</div>}
      {includeViewport && <div className="chat-chips" aria-label="Live viewport snapshot for next message">
        <span className="chat-chip" title="Captures live viewport PNG on send">Live viewport
          <button type="button" aria-label="Remove live viewport snapshot" onClick={() => setIncludeViewport(false)}><Icon name="close" small /></button>
        </span>
      </div>}
      {!!chips.length && <div className="chat-chips" aria-label="Selection sent as context">{chips.map(c => <span key={c.name} className="chat-chip" title={`Selected ${c.kind} sent as context`}>{c.name}
        <button type="button" aria-label={`Leave out ${c.name}`} onClick={() => setDropped(d => [...d, c.name])}><Icon name="close" small /></button></span>)}</div>}
      {queue.length > 0 && (
        <div className="chat-queue" role="region" aria-label="Queued follow-up messages" data-chat-queue="true">
          <div className="chat-queue-head">
            <span className="chat-queue-title">
              Queued ({queue.length}){queuePaused ? ' · paused' : ''}
            </span>
            <div className="chat-queue-head-actions">
              {queuePaused && !running && (
                <button type="button" className="chat-queue-action" onClick={() => setQueuePaused(false)}>
                  Resume
                </button>
              )}
              <button type="button" className="chat-queue-action" onClick={() => { setQueue([]); setQueuePaused(false); }}>
                Clear
              </button>
            </div>
          </div>
          <ul className="chat-queue-list">
            {queue.map((item, idx) => (
              <li key={item.id} className="chat-queue-item" data-chat-queue-item="true">
                <span className="chat-queue-index">#{idx + 1}</span>
                <span className="chat-queue-text" title={item.text}>{formatQueueSummary(item)}</span>
                <button type="button" className="chat-queue-item-btn steer" title="Stop current turn and run this next" onClick={() => steer(item)}>
                  Steer
                </button>
                <button type="button" className="chat-queue-item-btn" title="Move back to input" onClick={() => editQueued(item)}>
                  Edit
                </button>
                <button type="button" className="chat-queue-item-btn" aria-label={`Remove queued message ${idx + 1}`} onClick={() => setQueue(prev => removeQueuedTurn(prev, item.id))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="chat-input chat-composer-card" onSubmit={e => { e.preventDefault(); send(); }}>
        <input ref={fileInput} type="file" accept={`${ACCEPT},application/json,.json`} multiple hidden aria-label="Chat image file" onChange={e => { if (e.target.files) void attach([...e.target.files]); e.target.value = ''; }} />
        <textarea aria-label="Chat message" rows={2} value={text} disabled={!enabled} placeholder={props.blocked ?? (enabled ? (running ? 'Type follow-up to queue (⌘↵ to Steer now)…' : (props.modeGuidance?.placeholder ?? 'Ask for a part or a change…')) : 'Chat is off')}
          onChange={e => setText(e.target.value)}
          onPaste={e => { const files = [...e.clipboardData.files].filter(f => f.type.startsWith('image/') || /\.json$/i.test(f.name)); if (files.length) { e.preventDefault(); void attach(files); } }}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && running && hasDraft) {
              e.preventDefault();
              steer();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
          }} />
        <div className="chat-composer-bar">
          <div className="chat-composer-tools">
            <button type="button" className="tool chat-composer-icon" aria-label="Attach image" title="Attach image or JSON (or paste/drop)" disabled={!enabled || images.length >= 4} onClick={() => fileInput.current?.click()}><Icon name="image" small /></button>
            {props.captureViewport && <button type="button" className={'tool chat-composer-icon' + (includeViewport ? ' on' : '')} aria-label="Include live viewport snapshot" aria-pressed={includeViewport}
              title={includeViewport ? 'Viewport snapshot attached to next send' : 'Attach live viewport snapshot'}
              disabled={!enabled} onClick={() => setIncludeViewport(v => !v)}><Icon name="photo_camera" small /></button>}
            <span className="chat-composer-hint" aria-hidden="true">{running ? (hasDraft ? '↵ Queue · ⌘↵ Steer' : 'Type to queue…') : !enabled ? 'Offline · click ⚙ to connect' : 'Enter ↵'}</span>
          </div>
          <div className="chat-composer-actions">
            {running ? (
              <>
                {hasDraft && (
                  <>
                    <button type="button" className="chat-steer-btn" data-chat-steer-btn="true" title="Stop current turn (keep progress) and run this immediately" disabled={!!props.blocked} onClick={() => steer()}>
                      Steer
                    </button>
                    <button type="submit" className="primary chat-send-btn" data-chat-queue-btn="true" disabled={!!props.blocked}>
                      Queue
                    </button>
                  </>
                )}
                <button type="button" className="chat-stop-btn" onClick={stopActiveTurn}>Stop</button>
              </>
            ) : (
              <button type="submit" className="primary chat-send-btn" disabled={!enabled || !hasDraft || !!props.blocked}>Send</button>
            )}
          </div>
        </div>
      </form>
        </>
      )}
    </aside>
  );
}

const STEP_CAP_NOTICE_RE = /^Stopped after \d+ steps\./;

/** One part of an assistant message: a run of text, a tool call (a proposal's linked card under its `propose`), a notice, the thinking. */
function ChatPart({ part: p, taskRunBlocked, runStatuses, onContinue, ...props }: { part: StudioMessage['parts'][number]; taskRunBlocked: boolean; runStatuses: RunStatuses; onContinue?: () => void } & ChatPanelProps) {
  if (p.type === 'text') return <Message from="assistant">{compactLocalPaths(p.text)}</Message>;
  if (p.type === 'data-notice') {
    const text = compactLocalPaths(p.data.text);
    const showContinue = !!onContinue && STEP_CAP_NOTICE_RE.test(text.trim());
    return (
      <Message from="notice">
        <span className={showContinue ? 'chat-notice-row' : undefined}>
          <span>{text}</span>
          {showContinue && (
            <button
              type="button"
              className="chat-continue-btn"
              data-chat-continue="true"
              onClick={onContinue}
            >
              Continue
            </button>
          )}
        </span>
      </Message>
    );
  }
  // (O17c: the model's thinking, when the CLI streams it — one collapsed line.)
  if (p.type === 'reasoning') return p.text ? <Reasoning text={compactLocalPaths(p.text)} /> : null;
  if (p.type !== 'dynamic-tool') return null;
  const output = p.state === 'output-available' ? p.output as TaskRunChatOutput | undefined : undefined;
  const failed = p.state === 'output-error', summary = failed ? p.errorText ?? '' : output?.summary ?? '';
  const label = toolLabel(p.toolName, p.input), repair = label === 'propose_selected_follow_up_repair';
  const id = repair ? output?.proposalRef?.id : label === 'proposals.propose' && !failed ? /\bP\d+\b/.exec(summary)?.[0] : undefined;
  const proposal = id ? props.proposals?.find(q => q.id === id && (!repair || (q.follow_up_repair && q.at === output?.proposalRef?.at))) : undefined;
  const taskRun = label === 'requirements.plan_tasks' ? output?.taskRun : undefined;
  return <>
    <Tool failed={failed} label={compactLocalPaths(label)} summary={compactLocalPaths(summary)} icon={<Icon name={failed ? 'error' : 'build'} small />}>
      <code>{brief(p.input)}</code>
      {taskRun && props.taskRun && <TaskRunCards plan={taskRun} actions={props.taskRun} blocked={taskRunBlocked} statuses={runStatuses} />}
    </Tool>
    {proposal && <ProposalLink proposal={proposal} stale={!!props.proposalStale?.(proposal)} busy={!!props.proposalBusy} onAccept={() => props.onAcceptProposal?.(proposal)} onReject={() => props.onRejectProposal?.(proposal)} />}
  </>;
}

interface TaskRunCardProps {
  plan?: SavedTaskRunPlan;
  initialRun?: TaskRunLaunch;
  actions: NonNullable<ChatPanelProps['taskRun']>;
  blocked: boolean;
  statuses: RunStatuses;
}

function TaskRunCards({ initialRun, ...props }: TaskRunCardProps) {
  const [repairs, setRepairs] = useState<ReadonlyMap<string, { plan: SavedTaskRunPlan; version: object }>>(() => new Map());
  const prepared = (plan: SavedTaskRunPlan, version: object) => {
    const key = JSON.stringify([plan.sourceKey, plan.offer.revision, plan.offer.occurrences, plan.replaces?.runId]);
    setRepairs(prior => new Map(prior).set(key, { plan, version }));
  };
  return <>
    <TaskRunActions {...props} initialRun={initialRun} onPrepared={prepared} />
    {[...repairs].map(([key, { plan, version }]) => <section key={key} aria-label={plan.replaces ? 'Prepared replacement' : 'Prepared repair'}>
      <strong>{plan.replaces ? 'Prepared replacement' : 'Prepared repair'}</strong>
      <TaskRunActions {...props} plan={plan} repair startBlocked={version !== props.actions.workingVersion} onPrepared={prepared} />
    </section>)}
  </>;
}

function TaskRunActions({ plan, initialRun, actions, blocked, statuses, repair = false, startBlocked = false, onPrepared }: TaskRunCardProps & {
  repair?: boolean;
  startBlocked?: boolean;
  onPrepared(plan: SavedTaskRunPlan, version: object): void;
}) {
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [working, setWorking] = useState<'start' | 'checkpoint' | 'baseline' | { taskId: string; action: 'review' | 'rebuild' | 'replan' }>();
  const refreshing = useRef(false);
  const [refreshPending, setRefreshPending] = useState(false);
  const [admitted, setAdmitted] = useState(false);
  const [stopping, setStopping] = useState(false);
  const disabled = blocked || working !== undefined || refreshPending || stopping;
  const [launch, setLaunch] = useState<TaskRunLaunch>();
  const base = launch ?? initialRun;
  const latest = base && statuses.current.get(base.runId);
  const result = base && latest?.runKey === base.runKey && latest.revision >= base.revision ? { ...base, ...latest } : base;
  const [error, setError] = useState('');
  async function start() {
    if (busy.current || refreshing.current || stopping || blocked || startBlocked || !plan) return;
    busy.current = true;
    setWorking('start');
    setAdmitted(false);
    setError('');
    const showRun = (run: TaskRunLaunch) => {
      statuses.remember(run);
      setLaunch(run);
    };
    try {
      const launched = await actions.start(plan, run => {
        if (!mounted.current) return;
        showRun(run);
        setAdmitted(true);
      });
      if (!mounted.current) return;
      if (launched) showRun(launched);
      else setError('The saved source is no longer current. Save and inspect it again.');
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : 'Could not start the local task run.');
    } finally { busy.current = false; setWorking(undefined); }
  }
  const showStop = result?.phase === 'active' && (!!initialRun || (working === 'start' && admitted));
  const stopDisabled = stopping || (!!initialRun && (working !== undefined || refreshPending));
  async function stop() {
    if (!showStop || !result || stopDisabled) return;
    setStopping(true);
    setError('');
    try {
      const stopped = await actions.stop(result, !!initialRun);
      if (mounted.current) statuses.remember(stopped);
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : 'Could not stop the local task run.');
    } finally { if (mounted.current) setStopping(false); }
  }
  const refreshDisabled = blocked || refreshPending || stopping || (working !== undefined && !(working === 'start' && admitted));
  async function refresh(manual: boolean) {
    if (refreshDisabled || refreshing.current || !result) return;
    refreshing.current = true;
    setRefreshPending(true);
    if (manual) setError('');
    try {
      const snapshot = await actions.refresh(result);
      if (mounted.current) statuses.remember(snapshot);
    } catch (error) {
      if (manual && mounted.current) setError(prior => prior || (error instanceof Error ? error.message : 'Could not refresh the local task run.'));
    } finally {
      refreshing.current = false;
      if (mounted.current) setRefreshPending(false);
    }
  }
  const poll = useEffectEvent(() => { if (busy.current && working === 'start') void refresh(false); });
  useEffect(() => {
    if (working !== 'start' || !admitted) return;
    const timer = window.setInterval(() => poll(), 1000);
    return () => window.clearInterval(timer);
  }, [working, admitted]);
  async function openRunFile(kind: 'checkpoint' | 'baseline') {
    if (busy.current || refreshing.current || !result || (kind === 'checkpoint' && !result.checkpoint)) return;
    busy.current = true;
    setWorking(kind);
    setError('');
    try { await (kind === 'baseline' ? actions.openBaseline(result) : actions.openCheckpoint(result)); }
    catch (error) { setError(error instanceof Error ? error.message : `Could not open the local run ${kind}.`); }
    finally { busy.current = false; setWorking(undefined); }
  }
  async function review(task: TaskRunLaunch['tasks'][number], companion?: TaskRunLaunch['tasks'][number]) {
    if (busy.current || refreshing.current || !result || !task.review) return;
    busy.current = true;
    setWorking({ taskId: task.id, action: 'review' });
    setError('');
    try {
      const { attemptId, candidateDigest } = task.review;
      await actions.review({ runKey: result.runKey, runId: result.runId, taskId: task.id, attemptId, candidateDigest },
        companion?.review && { runKey: result.runKey, runId: result.runId, taskId: companion.id, ...companion.review });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not review the local worker candidate.');
    } finally { busy.current = false; setWorking(undefined); }
  }
  async function rebuild(task: TaskRunLaunch['tasks'][number]) {
    if (busy.current || refreshing.current || !result || !task.rebuild) return;
    busy.current = true;
    setWorking({ taskId: task.id, action: 'rebuild' });
    setError('');
    try { statuses.remember(await actions.rebuild(result, task.id, task.rebuild)); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not rebuild the local candidate.'); }
    finally { busy.current = false; setWorking(undefined); }
  }
  async function replan(task: TaskRunLaunch['tasks'][number]) {
    if (busy.current || refreshing.current || !result || !task.replan) return;
    const { runKey, runId, baselineDigest, revision } = result, version = actions.workingVersion;
    busy.current = true;
    setWorking({ taskId: task.id, action: 'replan' });
    setError('');
    try {
      const replacement = await actions.prepareTaskReplacement({ runKey, runId, baselineDigest, revision, taskId: task.id, pin: task.replan });
      if (replacement) onPrepared(replacement, version);
      else setError('The saved working model changed. Prepare the replacement again.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not prepare the replacement.');
    } finally { busy.current = false; setWorking(undefined); }
  }
  return <>
    {plan && <>
      <ul>{plan.offer.targets.map(target => {
        if (target.footprintMm) {
          const { currentFootprintMm: before, footprintMm: after } = target;
          return <li key={target.id}>{target.id} · Width × Depth {before.widthMm} × {before.depthMm} → {after.widthMm} × {after.depthMm} mm</li>;
        }
        const label = target.diameterMm !== undefined ? 'Diameter ' : target.widthMm !== undefined ? 'Width ' : target.depthMm !== undefined ? 'Depth ' : '';
        const current = target.currentHeightMm ?? target.currentWidthMm ?? target.currentDepthMm ?? target.currentDiameterMm;
        const requested = target.heightMm ?? target.widthMm ?? target.depthMm ?? target.diameterMm;
        return <li key={target.id}>{target.id} · {label}{current} → {requested} mm</li>;
      })}</ul>
      {(!plan.replaces || result?.replacement) && <Button variant="outline" size="sm" type="button" disabled={blocked || startBlocked} onClick={() => void actions.export(plan)}>Export task run</Button>}
      {isLocalTaskRunHost(window.location.hostname) && <Button variant="outline" size="sm" type="button" disabled={disabled || startBlocked} onClick={() => void start()}>{working === 'start' ? 'Starting local run…' : plan.replaces ? 'Start replacement' : repair ? 'Start repair' : 'Start local run'}</Button>}
    </>}
    {startBlocked && !result && <div role="status">Check the saved working model and prepare the repair again.</div>}
    {error && <div role="status">{error}</div>}
    {result && <div role="status">
      <span>{(initialRun ? 'Reopened local run' : result.reused ? 'Existing local run' : 'Local run started') + ' · ' + result.phase}</span>
      <Button variant="outline" size="sm" type="button" aria-label="Refresh local run status" disabled={refreshDisabled} onClick={() => void refresh(true)}>
        {refreshPending ? 'Refreshing…' : 'Refresh status'}
      </Button>
      {(showStop || stopping) && <Button variant="outline" size="sm" type="button" disabled={stopDisabled} onClick={() => void stop()}>
        {stopping ? 'Stopping…' : 'Stop local run'}
      </Button>}
      {initialRun && <Button variant="outline" size="sm" type="button" aria-label="Open run baseline"
        disabled={disabled || actions.modelViewBlocked} onClick={() => void openRunFile('baseline')}>
        {working === 'baseline' ? 'Verifying baseline…' : 'Open run baseline'}
      </Button>}
      {result.checkpoint && <Button variant="outline" size="sm" type="button" aria-label="Open approved checkpoint"
        disabled={disabled || actions.modelViewBlocked} onClick={() => void openRunFile('checkpoint')}>
        {working === 'checkpoint' ? 'Verifying checkpoint…' : 'Open approved checkpoint'}
      </Button>}
      {result.tasks.length === 2 && result.tasks.every(task => task.review) && <Button variant="outline" size="sm" type="button"
        disabled={disabled || actions.modelViewBlocked} onClick={() => void review(result.tasks[0], result.tasks[1])}>Review both candidates</Button>}
      <ul>{result.tasks.map(task => <li key={task.id}><span>{task.id + ' · ' + task.phase.replaceAll('-', ' ') + (task.reason ? ' · ' + task.reason : '')}</span>
        {task.review && <Button variant="outline" size="sm" type="button" aria-label={`Review candidate ${task.id}`}
          disabled={disabled || actions.modelViewBlocked}
          title={actions.modelViewBlocked ? 'Return to the current model view to review the candidate.' : undefined}
          onClick={() => void review(task)}>{typeof working === 'object' && working.taskId === task.id && working.action === 'review' ? 'Checking…' : 'Review'}</Button>}
        {task.rebuild && <Button variant="outline" size="sm" type="button" aria-label={`Rebuild candidate ${task.id}`}
          disabled={disabled} onClick={() => void rebuild(task)}>
          {typeof working === 'object' && working.taskId === task.id && working.action === 'rebuild' ? 'Rebuilding…' : 'Rebuild'}
        </Button>}
        {task.replan && <Button variant="outline" size="sm" type="button" aria-label={`Prepare replacement for ${task.id}`}
          disabled={disabled} onClick={() => void replan(task)}>
          {typeof working === 'object' && working.taskId === task.id && working.action === 'replan' ? 'Preparing…' : 'Prepare replacement'}
        </Button>}
        {task.nativeFailure && <details>
          <summary>{task.nativeFailure.verdict === 'fail' ? 'Failed native check' : 'Unresolved native check'} · {task.nativeFailure.code}</summary>
          <div>{task.nativeFailure.message}</div>
          <div>{task.nativeFailure.occurrence} / {task.nativeFailure.feature} · {task.nativeFailure.gate} · Attempt {task.nativeFailure.attemptId}</div>
          <div>Checked model revision <code>{task.nativeFailure.baselineDigest}</code></div>
          {statuses.selectFinding && <Button variant="outline" size="sm" type="button" disabled={disabled} aria-label={'Use failed check for ' + task.id + ' in chat'}
            onClick={() => statuses.selectFinding?.({ runKey: result.runKey, runId: result.runId, taskId: task.id,
              attemptId: task.nativeFailure!.attemptId, baselineDigest: task.nativeFailure!.baselineDigest })}>Use in chat</Button>}
        </details>}
      </li>)}</ul>
      {result.replacement && <details>
        <summary>Replacement provenance</summary>
        <div>Previous task {result.replacement.previous.taskId} · Attempt {result.replacement.previous.pin.attemptId}</div>
        <div>Run revision {result.replacement.previous.revision}</div>
        <code>{result.replacement.previous.runId}</code>
        <div>Accepted model SHA-256 <code>{result.replacement.acceptedSHA256}</code></div>
        <div>Task input digest <code>{result.replacement.inputDigest}</code></div>
      </details>}
      {!!result.approvals?.length && (
        <Suspense fallback={null}>
          <TaskRunApprovalHistory key={result.runId} run={result} read={actions.readApproval}
            workingVersion={actions.workingVersion} checkWorking={actions.checkWorkingApproval}
            prepareRepair={isLocalTaskRunHost(window.location.hostname) ? actions.prepareWorkingRepair : undefined}
            repairBlocked={blocked} onPrepared={onPrepared} />
        </Suspense>
      )}
    </div>}
  </>;
}
