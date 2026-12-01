// Provider-agnostic AI turn runner contract (#916) and shared in-process `cad-model` tool executor.
// Both the local `claude` CLI adapter (`cliRunner.ts`) and the in-process Direct AI SDK adapter
// (`directAiRunner.ts`) implement `AgentTurnRunner` and emit the exact same `ChatServerEvent` stream,
// `StateFile` mutations, Proposal gates, and `TurnOp` capture pipeline.
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { VersionLog } from '@barocss/cad-model/versions/log';
import { wantedOf } from '@barocss/cad-model/versions/tools';
import { runTool, type ChatState, type ToolOutcome } from '@barocss/cad-model/chat/tools';
import { GROUPS, v1Call, v2Result } from '@barocss/cad-model/chat/groups';
import { resolveDynamicToolCall, type WorkspaceMode } from '@barocss/cad-model/chat/dynamicToolset';
import { captureOp, type TurnOp } from '@barocss/cad-model/chat/merge';
import type { NameSelection } from '@barocss/cad-model/chat/tools';
import { isObj } from '@barocss/cad-model/util/guards';
import { PROMPT_CHARS } from '@barocss/cad-model/chat/proposals';
import { readTaskRunOffer, isTaskRunFindingSelection, type TaskRunOffer } from '../src/chat/taskRunOffer';
import { faceDiagnosisMatchesDocument, isFaceDiagnosisSelection } from '../src/chat/faceDiagnosis';
import { registerTeamLibraries, stateFileStore } from './cadMcp';
import { ROBOT_CHECK, robotCheckCall, robotL3 } from './robotL3/tool';
import { readSelectedNativeCheck, SELECTED_NATIVE_CHECK } from './taskRun/nativeEvidence';
import { readSelectedApprovalForTurn, SELECTED_APPROVAL_EVIDENCE, SELECTED_FOLLOW_UP_REPAIR } from './selectedApprovalEvidence';
import { readSelectedFaceDiagnosis, SELECTED_FACE_DIAGNOSIS } from './selectedFaceDiagnosis';

export type AgentRuntimeMode = 'cli' | 'direct';

export type ByokProvider = 'anthropic' | 'google' | 'openai' | 'openai-compatible';

/** Per-turn Bring-Your-Own-Key override sent from local/same-origin Studio. Never logged or persisted to disk. */
export interface ByokTurnOverride {
  provider: ByokProvider;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface TurnImage {
  media_type: string;
  data: string;
}

/** What a turn used (CLI result message or AI SDK usage): tokens, model turns/steps, cost. */
export interface TurnUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  num_turns?: number;
  total_cost_usd?: number;
}

export type ChatServerEvent =
  | { type: 'text'; delta: string }
  /** O17c: the model's thinking as the runtime streams it (additive: readers that take events by type ignore it). */
  | { type: 'reasoning'; delta: string }
  | { type: 'tool'; name: string; input: unknown; summary: string; isError: boolean; taskRunOffer?: TaskRunOffer; proposalRef?: { id: string; at: string } }
  | { type: 'state'; doc: StudioDoc; /** The turn's calls that changed the part since the last state (O133). */ ops?: TurnOp[] }
  | { type: 'done'; doc?: StudioDoc; selection?: NameSelection; session?: string; end: 'done' | 'aborted' | 'error'; error?: string; /** CG6: the turn's version log, when a call moved it. */ versions?: VersionLog; versionsWanted?: string[]; usage?: TurnUsage; ops?: TurnOp[] };

export interface SelectedTurnTools {
  nativeCheck?: boolean;
  approval?: boolean;
  followUpRepair?: boolean;
  faceDiagnosis?: boolean;
}

export interface AgentRunnerStatus {
  enabled: boolean;
  model: string;
  via?: string;
  reason?: string;
  runtime?: AgentRuntimeMode;
  provider?: string;
}

export interface AgentTurnRequest {
  /** Path to the per-turn serialized `StateFile` on disk. */
  statePath: string;
  /** Working directory for the turn/session. */
  workDir: string;
  /** Complete turn prompt (state note + user text + contextual notes). */
  prompt: string;
  /** Original request text before server notes (used for CAD_PROMPT / intent routing). */
  rawText: string;
  /** Latest authored user message (used for autonomy & intent routing). */
  authoredText: string;
  /** Current StudioDoc at turn start. */
  doc: StudioDoc;
  /** Base64 images attached to this turn. */
  images: TurnImage[];
  /** Optional session ID to resume. */
  session?: string;
  /** Effective autonomy level (1–4) for this turn. */
  autonomyLevel: number;
  /** Whether the user explicitly required approval for changes in this turn. */
  approvalRequested: boolean;
  /** Optional active workspace mode (`model | sketch | drawing | assembly`). */
  workspaceMode?: WorkspaceMode;
  /** Optional turn-scoped diagnostic/approval tools enabled for this turn. */
  selectedTools: SelectedTurnTools;
  /** Optional local task run directory (for `read_selected_native_check`). */
  taskRunDir?: string;
  /** Optional team libraries directory. */
  teamDir?: string | null;
  /** Optional model override. */
  model?: string;
  /** Optional per-turn BYOK provider/model/key override (Direct AI SDK runner only). */
  byok?: ByokTurnOverride;
  /** Maximum agent tool/model steps for this turn. */
  maxTurns?: number;
}

export interface AgentTurnContext {
  emit: (event: ChatServerEvent) => void;
  signal: AbortSignal;
}

/** Provider-agnostic chat turn execution interface implemented by CLI and Direct AI SDK runners. */
export interface AgentTurnRunner {
  readonly runtime: AgentRuntimeMode;
  status(): Promise<AgentRunnerStatus>;
  runTurn(request: AgentTurnRequest, ctx: AgentTurnContext): Promise<void>;
}

/** The v1 handler name a call runs (supports both standard v2 group calls and dynamic `<group>__<action>` calls). */
export function v1NameOf(name: string, input: unknown): string {
  const dyn = resolveDynamicToolCall(name, input);
  if (dyn) return dyn.v1Name;
  const v = v1Call(name, input);
  return v && !('error' in v) ? v.name : name;
}

const r0 = (v: number) => Math.round(v);

/** One line for a tool result in the transcript (shared by CLI and Direct AI SDK runners). */
export function summarize(name: string, text: string, isError: boolean): string {
  let j: Record<string, any>;
  try { j = JSON.parse(text); } catch { return text.slice(0, 160); }
  if (isError || j.ok === false) return String(j.error ?? text);
  if (name === SELECTED_NATIVE_CHECK) return String(j.finding?.code ?? 'Selected native check');
  if (name === SELECTED_APPROVAL_EVIDENCE) return 'Selected approval evidence';
  if (name === SELECTED_FACE_DIAGNOSIS) return `${j.part} · ${j.requirement?.id} · ${j.face} missing · repair unavailable`;
  if (name === SELECTED_FOLLOW_UP_REPAIR && typeof j.proposal === 'string') return `${j.proposal} ready for review`;
  if (name === 'inspect_local_task_plan' && Array.isArray(j.targets) && Array.isArray(j.issues)) {
    const hasDimension = Array.isArray(j.tasks) && j.tasks.some(task => task?.field === 'width' || task?.field === 'depth' || task?.field === 'diameter' || task?.field === 'footprint');
    const dimension = hasDimension || j.issues.some(issue => issue?.code === 'SHARED_HOLE_PATTERN') ? 'dimension' : 'height';
    return j.status === 'ready' ? `${j.targets.length} local ${dimension} target${j.targets.length === 1 ? '' : 's'} ready` : `Local ${dimension} plan blocked · ${j.issues.length} issue${j.issues.length === 1 ? '' : 's'}`;
  }
  if (name === 'get_drawing_dimensions' && Array.isArray(j.dimensions)) return `${j.dimensions.length} linear dimensions · sheet ${j.sheet}`;
  if (name === 'calculate_drawing_tolerance_stack' && j.unit === 'mm') return `Nominal ${j.nominal} mm · worst case ${j.minimum} to ${j.maximum} mm`;
  if (name === 'list_native_joints' && Array.isArray(j.edges)) return `${j.edges.length} native joints · ${j.body}`;
  if (name === 'measure_edge_continuity' && j.status === 'measured') {
    if (j.curvature?.status === 'measured') return `${Number(j.curvature.maximumDifference.toPrecision(7))} mm⁻¹ curvature difference · ${j.sampleCount} samples · ${j.edgeName ?? j.edgeId}`;
    const angles = `${Number(j.minimumAngleDegrees.toPrecision(7))}–${Number(j.maximumAngleDegrees.toPrecision(7))}°`;
    if (j.curvature?.status === 'unavailable') return `${angles} · curvature unavailable · ${j.edgeName ?? j.edgeId}`;
    return `${angles} · ${j.sampleCount} samples · ${j.edgeName ?? j.edgeId}`;
  }
  if (name === 'get_part_summary') return `${j.feature_count} features, ${j.bodies?.length ?? 0} bodies`;
  if (name === 'check_printability' && Array.isArray(j.rules)) return `${j.process ?? 'no process'}: ${j.rules.map((r: { id: string; status: string }) => `${r.id} ${r.status}`).join(', ')}`;
  if (name === 'select') return `selected ${[...(j.selected?.faces ?? []), ...(j.selected?.edges ?? []), ...(j.selected?.bodies ?? [])].length}`;
  if (name === 'get_assembly') return `${(j.instances?.length ?? 0) + 1} parts, ${j.mates?.length ?? 0} mates${j.problems?.length ? `, ${j.problems.length} unmet` : ''}`;
  if (typeof j.did === 'string' && !Array.isArray(j.bodies)) return `${j.did}${j.unmet_mates?.length ? ` (${j.unmet_mates.length} unmet mate${j.unmet_mates.length > 1 ? 's' : ''})` : ''}`;
  if (Array.isArray(j.bodies)) {
    const v = j.bodies.reduce((s: number, b: { volume: number | null }) => s + (b.volume ?? 0), 0);
    return `${j.did} → ${j.bodies.length} bod${j.bodies.length === 1 ? 'y' : 'ies'}, ${r0(v)} mm³`;
  }
  return text.length > 160 ? text.slice(0, 157) + '…' : text;
}

export function readyTaskRunOffer(text: string, input: unknown): TaskRunOffer | null {
  try {
    const result = JSON.parse(text), offer = readTaskRunOffer(result);
    const requested = input && typeof input === 'object' ? (input as { occurrences?: unknown }).occurrences : undefined;
    return result.status === 'ready' && Array.isArray(result.issues) && result.issues.length === 0
      && offer && Array.isArray(requested) && requested.length === offer.occurrences.length
      && offer.occurrences.every((occurrence, index) => requested[index] === occurrence) ? offer : null;
  } catch { return null; }
}

export interface InProcessToolExecutionResult {
  /** Canonical v2 tool name reported in SSE events (`features`, `query`, `describe`, etc.). */
  canonicalName: string;
  /** Canonical v2 tool arguments reported in SSE events (with `action` populated for direct calls). */
  canonicalInput: unknown;
  /** Resolved v1 handler name (for summary/offer/proposal detection). */
  handler: string;
  /** Tool response JSON/text as the model reads it. */
  text: string;
  isError: boolean;
  summary: string;
  changed: boolean;
  version: number;
  doc: StudioDoc;
  newOps: TurnOp[];
  images?: { data: string; mediaType: 'image/png' }[];
  taskRunOffer?: TaskRunOffer;
  proposalRef?: { id: string; at: string };
}

export interface InProcessToolExecutor {
  readonly enabledSpecialTools: {
    robotCheck: boolean;
    selectedNativeCheck: boolean;
    selectedApproval: boolean;
    selectedFollowUpRepair: boolean;
    selectedFaceDiagnosis: boolean;
  };
  execute(toolName: string, args: unknown): Promise<InProcessToolExecutionResult>;
  snapshot(): {
    doc: StudioDoc;
    changed: boolean;
    remainingOps: TurnOp[];
    versions?: VersionLog;
    versionsChanged: boolean;
    versionsWanted?: string[];
    selection?: NameSelection;
  };
}

let inProcessEvalRevision = 1;

/**
 * Creates an in-process `cad-model` tool executor sharing the exact same `StateFile`, `runTool`,
 * `captureOp`, Proposal review gates, autonomy enforcement, and special studio tools as `cadMcp.ts`.
 */
export async function createInProcessToolExecutor(options: {
  statePath: string;
  autonomyLevel: number;
  approvalRequested: boolean;
  rawText: string;
  model: string;
  maxTurns: number;
  taskRunDir?: string;
  teamDir?: string | null;
}): Promise<InProcessToolExecutor> {
  if (options.teamDir) registerTeamLibraries(options.teamDir);
  const store = stateFileStore(options.statePath);
  const saved = await store.open();
  const evaluate = async (doc: StudioDoc, screwWinding?: number) => evaluateDoc(doc, inProcessEvalRevision++, 8, false, screwWinding);

  const findingSelection = options.taskRunDir && isTaskRunFindingSelection(saved.taskFinding) ? saved.taskFinding : undefined;
  const faceDiagnosis = isFaceDiagnosisSelection(saved.selectedFaceDiagnosis) && faceDiagnosisMatchesDocument(saved.doc, saved.selectedFaceDiagnosis)
    ? saved.selectedFaceDiagnosis : undefined;
  const approval = await readSelectedApprovalForTurn(saved.selectedApproval, saved.versions);

  const first = await evaluate(saved.doc);
  let state: ChatState = {
    doc: saved.doc,
    turnBase: saved.doc,
    bodies: first.ok ? first.bodies : [],
    ...(saved.rowFiles ? { rowFiles: saved.rowFiles } : {}),
    ...(saved.selection ? { selection: saved.selection } : {}),
    ...(saved.images ? { images: saved.images } : {}),
    ...(saved.turns ? { turns: saved.turns } : {}),
    ...(saved.versions ? { versions: saved.versions } : {}),
  };
  let changed = saved.changed;
  let version = saved.version;
  let versionsChanged = false;
  const ops: TurnOp[] = [];
  let sentOps = 0;

  const save = (why: 'change' | 'select' | 'versions') =>
    store.save({
      doc: state.doc,
      ...(state.selection ? { selection: state.selection } : {}),
      changed,
      version,
      ops,
      ...(state.versions ? { versions: state.versions } : {}),
      versionsChanged,
      ...(state.versionsWanted?.length ? { versionsWanted: state.versionsWanted } : {}),
    }, why);

  const takeNewOps = (): TurnOp[] => {
    const out = ops.slice(sentOps);
    sentOps = ops.length;
    return out;
  };

  /** Runs `fn` with the exact CAD_* environment variables `cadMcp` receives, then restores them cleanly. */
  async function withTurnEnv<T>(fn: () => Promise<T>): Promise<T> {
    const updates: Record<string, string> = {
      CAD_AUTONOMY: String(options.autonomyLevel),
      CAD_MODEL: options.model,
      CAD_MAX_TURNS: String(options.maxTurns),
      CAD_PROMPT: options.rawText.slice(0, PROMPT_CHARS),
    };
    const prev = new Map<string, string | undefined>();
    for (const [k, v] of Object.entries(updates)) {
      prev.set(k, process.env[k]);
      process.env[k] = v;
    }
    try {
      return await fn();
    } finally {
      for (const [k, v] of prev) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  // Serial execution queue: each tool call sees the document left by the previous one.
  let queue: Promise<unknown> = Promise.resolve();

  const executeSerialized = async (toolName: string, rawArgs: unknown): Promise<InProcessToolExecutionResult> => {
    const argsObj = isObj(rawArgs) ? rawArgs : {};

    // 1. Special turn-scoped tools (identical to cadMcp.ts).
    if (robotL3() && toolName === ROBOT_CHECK) {
      const r = await robotCheckCall(state.doc, state.bodies, evaluate, argsObj);
      return {
        canonicalName: ROBOT_CHECK,
        canonicalInput: argsObj,
        handler: ROBOT_CHECK,
        text: r.text,
        isError: !!r.isError,
        summary: summarize(ROBOT_CHECK, r.text, !!r.isError),
        changed: false,
        version,
        doc: state.doc,
        newOps: [],
      };
    }
    if (findingSelection && options.taskRunDir && toolName === SELECTED_NATIVE_CHECK) {
      const result = readSelectedNativeCheck(options.taskRunDir, findingSelection, state.doc, argsObj);
      const text = JSON.stringify(result);
      const isError = 'error' in result;
      return {
        canonicalName: SELECTED_NATIVE_CHECK,
        canonicalInput: argsObj,
        handler: SELECTED_NATIVE_CHECK,
        text,
        isError,
        summary: summarize(SELECTED_NATIVE_CHECK, text, isError),
        changed: false,
        version,
        doc: state.doc,
        newOps: [],
      };
    }
    if (approval && toolName === SELECTED_APPROVAL_EVIDENCE) {
      const hasArgs = Object.keys(argsObj).length > 0;
      const text = hasArgs
        ? JSON.stringify({ ok: false, error: 'The selected approval evidence tool takes no arguments.' })
        : JSON.stringify({ file: approval.file });
      return {
        canonicalName: SELECTED_APPROVAL_EVIDENCE,
        canonicalInput: argsObj,
        handler: SELECTED_APPROVAL_EVIDENCE,
        text,
        isError: hasArgs,
        summary: summarize(SELECTED_APPROVAL_EVIDENCE, text, hasArgs),
        changed: false,
        version,
        doc: state.doc,
        newOps: [],
      };
    }
    if (faceDiagnosis && toolName === SELECTED_FACE_DIAGNOSIS) {
      const result = await readSelectedFaceDiagnosis(faceDiagnosis, state.doc, evaluate, argsObj);
      const text = JSON.stringify(result);
      const isError = 'error' in result;
      return {
        canonicalName: SELECTED_FACE_DIAGNOSIS,
        canonicalInput: argsObj,
        handler: SELECTED_FACE_DIAGNOSIS,
        text,
        isError,
        summary: summarize(SELECTED_FACE_DIAGNOSIS, text, isError),
        changed: false,
        version,
        doc: state.doc,
        newOps: [],
      };
    }

    // 2. Dynamic direct tool (`<group>__<action>`) or standard v2 group tool (`GROUPS`) or `SELECTED_FOLLOW_UP_REPAIR`.
    const resolvedDynamic = resolveDynamicToolCall(toolName, argsObj);
    const canonicalName = resolvedDynamic ? resolvedDynamic.group : toolName;
    const canonicalInput = resolvedDynamic
      ? (resolvedDynamic.group === 'model' ? resolvedDynamic.v1Args : resolvedDynamic.v2Args)
      : argsObj;

    const repair = canonicalName === SELECTED_FOLLOW_UP_REPAIR ? approval?.repair : undefined;
    if (!repair && !(canonicalName in GROUPS)) {
      const text = JSON.stringify({ ok: false, error: `Unknown tool: ${toolName}. The tools are ${Object.keys(GROUPS).join(', ')}.` });
      return {
        canonicalName: toolName,
        canonicalInput: argsObj,
        handler: toolName,
        text,
        isError: true,
        summary: summarize(toolName, text, true),
        changed: false,
        version,
        doc: state.doc,
        newOps: [],
      };
    }

    const before = state.doc;
    const handler = v1NameOf(canonicalName, canonicalInput);
    const approvalNeeded = saved.approvalRequired || options.approvalRequested;
    const callState: ChatState = approvalNeeded ? { ...state, approvalRequired: true } : state;

    const out: ToolOutcome = await withTurnEnv(async () =>
      repair
        ? (await import('./selectedFollowUpRepair')).prepareSelectedFollowUpRepair(callState, canonicalInput, repair, evaluate)
        : runTool(callState, canonicalName, canonicalInput, evaluate),
    );

    if (out.changed) {
      const v1 = v1Call(canonicalName, canonicalInput);
      ops.push(captureOp(
        before,
        out.state.doc,
        v1 && !('error' in v1) ? v1.name : canonicalName,
        v1 && !('error' in v1) ? v1.args : repair && isObj(canonicalInput) ? canonicalInput : {},
      ));
    }

    const asked = out.isError ? wantedOf(out.content) : [];
    const next = asked.length
      ? { ...out.state, versionsWanted: [...new Set([...(out.state.versionsWanted ?? []), ...asked])] }
      : out.state;
    const logMoved = next.versions !== state.versions;
    const wantedMoved = next.versionsWanted !== state.versionsWanted;
    state = next;
    changed ||= out.changed;
    if (out.changed) version++;
    versionsChanged ||= logMoved;

    const unsaved = out.changed ? save('change') : logMoved || wantedMoved ? save('versions') : handler === 'select' ? save('select') : null;
    const exactRead = handler === 'approved_requirement_evidence' || handler === 'inspect_local_task_plan';
    const text = exactRead && !out.isError ? out.content : v2Result(out.content, handler);
    const isError = out.isError || !!unsaved || /"ok":false/.test(text);
    const offer = !isError && handler === 'inspect_local_task_plan' ? readyTaskRunOffer(text, canonicalInput) : null;
    const op = handler === SELECTED_FOLLOW_UP_REPAIR && !isError ? ops.at(-1) : undefined;
    const proposal = op?.tool === handler ? op.effect.proposals.find(p => p.follow_up_repair) : undefined;
    const newOps = out.changed ? takeNewOps() : [];

    return {
      canonicalName,
      canonicalInput,
      handler,
      text: unsaved ? `${text}\nNot saved: ${unsaved}` : text,
      isError,
      summary: summarize(handler, text, isError),
      changed: out.changed,
      version,
      doc: state.doc,
      newOps,
      ...(out.images?.length ? { images: out.images } : {}),
      ...(offer ? { taskRunOffer: offer } : {}),
      ...(proposal ? { proposalRef: { id: proposal.id, at: proposal.at } } : {}),
    };
  };

  return {
    enabledSpecialTools: {
      robotCheck: robotL3(),
      selectedNativeCheck: !!(findingSelection && options.taskRunDir),
      selectedApproval: !!approval,
      selectedFollowUpRepair: !!approval?.repair,
      selectedFaceDiagnosis: !!faceDiagnosis,
    },
    execute(toolName: string, args: unknown) {
      const next = queue.then(() => executeSerialized(toolName, args));
      queue = next.catch(() => {});
      return next;
    },
    snapshot() {
      return {
        doc: state.doc,
        changed,
        remainingOps: takeNewOps(),
        ...(state.versions ? { versions: state.versions } : {}),
        versionsChanged,
        ...(state.versionsWanted?.length ? { versionsWanted: state.versionsWanted } : {}),
        ...(state.selection ? { selection: state.selection } : {}),
      };
    },
  };
}
