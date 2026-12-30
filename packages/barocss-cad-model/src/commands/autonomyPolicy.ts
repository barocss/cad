/**
 * Agent Autonomy Tier Protocol (`barocss/cad#4973`):
 *
 * Pure, zero-dependency protocol enforcing:
 * 1. Mandatory tool risk-tier classification (`read`, `propose`, `mutate_doc`, `consequential`)
 *    with strict rejection of unclassified/unregistered tools.
 * 2. Session autonomy tiers (`observe_only` -> `propose_only` -> `supervised_edit` -> `autonomous_sim`),
 *    defaulting strictly to the lowest tier (`observe_only`) with explicit, audited escalation.
 * 3. Human-in-the-loop approval queue for above-tier calls with frozen argument snapshots,
 *    single-use execution tokens, secret-redacted argument summaries, and hard expiration
 *    (expired approvals are never auto-executed).
 * 4. Tamper-resistant, immutable audit log recording every session start, tier change,
 *    approval request/decision/expiration, execution, and refusal with actor & timestamp.
 */

export const TOOL_RISK_TIERS = ['read', 'propose', 'mutate_doc', 'consequential'] as const;
export type ToolRiskTier = (typeof TOOL_RISK_TIERS)[number];

export const SESSION_AUTONOMY_TIERS = [
  'observe_only',
  'propose_only',
  'supervised_edit',
  'autonomous_sim',
] as const;
export type SessionAutonomyTier = (typeof SESSION_AUTONOMY_TIERS)[number];

export const DEFAULT_SESSION_AUTONOMY_TIER: SessionAutonomyTier = 'observe_only';
export const DEFAULT_APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_ARG_SUMMARY_CHARS = 512;
const SECRET_KEY_RE = /(?:token|secret|password|passwd|api_?key|authorization|bearer|credential)/i;

const RISK_RANK: Readonly<Record<ToolRiskTier, number>> = Object.freeze({
  read: 0,
  propose: 1,
  mutate_doc: 2,
  consequential: 3,
});

const SESSION_MAX_RISK: Readonly<Record<SessionAutonomyTier, ToolRiskTier>> = Object.freeze({
  observe_only: 'read',
  propose_only: 'propose',
  supervised_edit: 'mutate_doc',
  autonomous_sim: 'consequential',
});

const RISK_REQUIRED_SESSION: Readonly<Record<ToolRiskTier, SessionAutonomyTier>> = Object.freeze({
  read: 'observe_only',
  propose: 'propose_only',
  mutate_doc: 'supervised_edit',
  consequential: 'autonomous_sim',
});

export type ConsequentialActionKind =
  | 'manufacturing_export'
  | 'file_export'
  | 'delete'
  | 'external_transfer';

export type AutonomyPolicyErrorCode =
  | 'INVALID_TOOL_NAME'
  | 'UNCLASSIFIED_TOOL'
  | 'DUPLICATE_TOOL'
  | 'UNREGISTERED_TOOL'
  | 'INVALID_SESSION_ID'
  | 'INVALID_SESSION_TIER'
  | 'INVALID_TIER_TRANSITION'
  | 'EXPLICIT_ESCALATION_REQUIRED'
  | 'INVALID_ACTOR'
  | 'INVALID_REASON'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_TTL'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_NOT_FOUND'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_ALREADY_APPROVED'
  | 'APPROVAL_ALREADY_USED';

export class AutonomyPolicyError extends Error {
  readonly code: AutonomyPolicyErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: AutonomyPolicyErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'AutonomyPolicyError';
    this.code = code;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export interface ToolRiskDescriptor {
  readonly name: string;
  readonly riskTier: ToolRiskTier;
  readonly description?: string;
  readonly consequentialKind?: ConsequentialActionKind;
  /** Optional safety belt: require explicit per-call approval even at `autonomous_sim`. */
  readonly alwaysRequireApproval?: boolean;
  readonly summarizeArgs?: (args: Readonly<Record<string, unknown>>) => string;
  readonly describeExpectedEffect?: (args: Readonly<Record<string, unknown>>) => string;
}

export interface RegisterToolOptions {
  readonly allowOverride?: boolean;
}

export type PendingApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';

export interface PendingApprovalSnapshot {
  readonly approvalId: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly riskTier: ToolRiskTier;
  readonly requiredSessionTier: SessionAutonomyTier;
  readonly currentSessionTier: SessionAutonomyTier;
  readonly requestedBy: string;
  readonly requestedAt: number;
  readonly expiresAt: number;
  readonly argSummary: string;
  readonly expectedEffect: string;
  readonly status: PendingApprovalStatus;
  readonly decidedBy?: string;
  readonly decidedAt?: number;
  readonly decisionNote?: string;
  readonly executedAt?: number;
}

export type AutonomyAuditEventKind =
  | 'session_started'
  | 'tier_escalated'
  | 'tier_deescalated'
  | 'approval_requested'
  | 'approval_granted'
  | 'approval_rejected'
  | 'approval_expired'
  | 'tool_executed'
  | 'tool_refused';

export interface AutonomyAuditEntry {
  readonly seq: number;
  readonly event: AutonomyAuditEventKind;
  readonly sessionId: string;
  readonly timestamp: number;
  readonly isoTimestamp: string;
  readonly actor: string;
  readonly sessionTier: SessionAutonomyTier;
  readonly previousTier?: SessionAutonomyTier;
  readonly toolName?: string;
  readonly riskTier?: ToolRiskTier;
  readonly approvalId?: string;
  readonly argSummary?: string;
  readonly expectedEffect?: string;
  readonly expiresAt?: number;
  readonly approvedBy?: string;
  readonly reason?: string;
  readonly code?: AutonomyPolicyErrorCode;
  readonly outcome: string;
}

export interface AutonomySession {
  readonly id: string;
  readonly tier: SessionAutonomyTier;
  readonly registry: AutonomyToolRegistry;
  readonly defaultApprovalTtlMs: number;
}

export interface CreateAutonomySessionOptions {
  readonly sessionId: string;
  readonly actor: string;
  readonly registry?: AutonomyToolRegistry;
  /** Defaults strictly to `'observe_only'` (lowest tier). Higher tiers require `escalationReason`. */
  readonly initialTier?: SessionAutonomyTier;
  readonly escalationReason?: string;
  readonly defaultApprovalTtlMs?: number;
  readonly now?: number;
}

export interface ToolInvocationRequest<TResult> {
  readonly toolName: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly actor: string;
  readonly expectedEffect?: string;
  readonly approvalTtlMs?: number;
  readonly now?: number;
  readonly execute: (frozenArgs: Readonly<Record<string, unknown>>) => TResult;
}

export interface AsyncToolInvocationRequest<TResult> {
  readonly toolName: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly actor: string;
  readonly expectedEffect?: string;
  readonly approvalTtlMs?: number;
  readonly now?: number;
  readonly execute: (frozenArgs: Readonly<Record<string, unknown>>) => Promise<TResult> | TResult;
}

export type ToolInvocationOutcome<TResult> =
  | {
      readonly status: 'executed';
      readonly toolName: string;
      readonly riskTier: ToolRiskTier;
      readonly result: TResult;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly status: 'approval_required';
      readonly approvalId: string;
      readonly toolName: string;
      readonly riskTier: ToolRiskTier;
      readonly requiredSessionTier: SessionAutonomyTier;
      readonly currentSessionTier: SessionAutonomyTier;
      readonly argSummary: string;
      readonly expectedEffect: string;
      readonly expiresAt: number;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly status: 'refused';
      readonly code: AutonomyPolicyErrorCode;
      readonly toolName: string;
      readonly riskTier?: ToolRiskTier;
      readonly message: string;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly status: 'execution_failed';
      readonly toolName: string;
      readonly riskTier: ToolRiskTier;
      readonly error: string;
      readonly auditEntry: AutonomyAuditEntry;
    };

export type ApprovalDecisionResult =
  | {
      readonly ok: true;
      readonly approval: PendingApprovalSnapshot;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly ok: false;
      readonly code: AutonomyPolicyErrorCode;
      readonly message: string;
      readonly approval?: PendingApprovalSnapshot;
      readonly auditEntry?: AutonomyAuditEntry;
    };

export interface ExecuteApprovedOptions {
  readonly actor?: string;
  readonly now?: number;
}

export type ApprovedExecutionOutcome<TResult> =
  | {
      readonly status: 'executed';
      readonly approvalId: string;
      readonly toolName: string;
      readonly riskTier: ToolRiskTier;
      readonly approvedBy: string;
      readonly result: TResult;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly status: 'refused';
      readonly code: AutonomyPolicyErrorCode;
      readonly approvalId: string;
      readonly toolName?: string;
      readonly riskTier?: ToolRiskTier;
      readonly message: string;
      readonly auditEntry: AutonomyAuditEntry;
    }
  | {
      readonly status: 'execution_failed';
      readonly approvalId: string;
      readonly toolName: string;
      readonly riskTier: ToolRiskTier;
      readonly approvedBy: string;
      readonly error: string;
      readonly auditEntry: AutonomyAuditEntry;
    };

interface MutablePendingApproval {
  readonly approvalId: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly riskTier: ToolRiskTier;
  readonly requiredSessionTier: SessionAutonomyTier;
  readonly currentSessionTier: SessionAutonomyTier;
  readonly requestedBy: string;
  readonly requestedAt: number;
  readonly expiresAt: number;
  readonly argSummary: string;
  readonly expectedEffect: string;
  readonly argsSnapshot: Readonly<Record<string, unknown>>;
  status: PendingApprovalStatus;
  decidedBy?: string;
  decidedAt?: number;
  decisionNote?: string;
  executedAt?: number;
}

interface InternalSessionState {
  readonly id: string;
  tier: SessionAutonomyTier;
  readonly registry: AutonomyToolRegistry;
  readonly defaultApprovalTtlMs: number;
  approvalSeq: number;
  auditSeq: number;
  readonly pending: Map<string, MutablePendingApproval>;
  readonly auditLog: AutonomyAuditEntry[];
}

const SESSION_STATE = new WeakMap<AutonomySession, InternalSessionState>();

export function isValidToolRiskTier(value: unknown): value is ToolRiskTier {
  return typeof value === 'string' && (TOOL_RISK_TIERS as readonly string[]).includes(value);
}

export function isValidSessionAutonomyTier(value: unknown): value is SessionAutonomyTier {
  return typeof value === 'string' && (SESSION_AUTONOMY_TIERS as readonly string[]).includes(value);
}

export function requiredSessionTierForRisk(riskTier: ToolRiskTier): SessionAutonomyTier {
  return RISK_REQUIRED_SESSION[riskTier];
}

export function maxRiskTierForSession(sessionTier: SessionAutonomyTier): ToolRiskTier {
  return SESSION_MAX_RISK[sessionTier];
}

export function isToolAllowedInSessionTier(
  riskTier: ToolRiskTier,
  sessionTier: SessionAutonomyTier,
): boolean {
  return RISK_RANK[riskTier] <= RISK_RANK[SESSION_MAX_RISK[sessionTier]];
}

function assertNonEmptyString(
  value: unknown,
  code: AutonomyPolicyErrorCode,
  label: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AutonomyPolicyError(code, `${label} must be a non-empty string`);
  }
  return value.trim();
}

function resolveTimestamp(now?: number): number {
  const ts = now === undefined ? Date.now() : now;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) {
    throw new AutonomyPolicyError('INVALID_TIMESTAMP', `timestamp must be a finite non-negative number (got ${String(ts)})`);
  }
  return ts;
}

function resolvePositiveTtl(ttlMs: number | undefined, fallback: number): number {
  const v = ttlMs === undefined ? fallback : ttlMs;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new AutonomyPolicyError('INVALID_TTL', `approvalTtlMs must be a positive finite number (got ${String(v)})`);
  }
  return v;
}

function deepCloneAndFreeze<T>(value: T, ancestors = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) {
    return Object.freeze(new Date(value.getTime())) as unknown as T;
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value) as unknown as T;
  }
  const obj = value as object;
  if (ancestors.has(obj)) return '[Circular]' as unknown as T;
  ancestors.add(obj);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(value.map((item) => deepCloneAndFreeze(item, ancestors))) as unknown as T;
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      Object.defineProperty(out, k, {
        value: deepCloneAndFreeze((value as Record<string, unknown>)[k], ancestors),
        enumerable: true,
        configurable: false,
        writable: false,
      });
    }
    return Object.freeze(out) as unknown as T;
  } finally {
    ancestors.delete(obj);
  }
}

function sanitizeForSummary(value: unknown, depth = 0, ancestors = new WeakSet<object>()): unknown {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 120 ? `${value.slice(0, 117)}...` : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return `Uint8Array(${value.byteLength}B)`;
  if (depth >= 3) return '[...]';
  if (typeof value === 'object') {
    if (ancestors.has(value)) return '[Circular]';
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        const slice = value.slice(0, 8).map((v) => sanitizeForSummary(v, depth + 1, ancestors));
        if (value.length > 8) slice.push(`...(+${value.length - 8})`);
        return slice;
      }
      const out: Record<string, unknown> = Object.create(null);
      const keys = Object.keys(value as Record<string, unknown>)
        .filter((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
        .sort();
      for (const k of keys.slice(0, 16)) {
        out[k] = SECRET_KEY_RE.test(k)
          ? '[REDACTED]'
          : sanitizeForSummary((value as Record<string, unknown>)[k], depth + 1, ancestors);
      }
      if (keys.length > 16) out['...'] = `+${keys.length - 16} keys`;
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  return String(value);
}

function buildDefaultArgSummary(args: Readonly<Record<string, unknown>>): string {
  try {
    const raw = JSON.stringify(sanitizeForSummary(args));
    if (!raw) return '{}';
    return raw.length > MAX_ARG_SUMMARY_CHARS
      ? `${raw.slice(0, MAX_ARG_SUMMARY_CHARS - 3)}...`
      : raw;
  } catch {
    return '{...}';
  }
}

function buildDefaultExpectedEffect(tool: ToolRiskDescriptor): string {
  if (tool.description && tool.description.trim().length > 0) {
    return tool.description.trim();
  }
  switch (tool.riskTier) {
    case 'read':
      return `Inspect state via "${tool.name}" without mutating the document or external artifacts.`;
    case 'propose':
      return `Generate a reviewable proposal via "${tool.name}" without applying document changes.`;
    case 'mutate_doc':
      return `Modify the active CAD document via "${tool.name}".`;
    case 'consequential':
      return tool.consequentialKind
        ? `Perform consequential ${tool.consequentialKind.replace(/_/g, ' ')} via "${tool.name}".`
        : `Perform consequential external/file action via "${tool.name}".`;
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Strict tool risk-tier registry. Refuses any tool registered without an explicit
 * valid `riskTier` (`read | propose | mutate_doc | consequential`).
 */
export class AutonomyToolRegistry {
  private readonly tools = new Map<string, ToolRiskDescriptor>();

  registerTool(descriptor: ToolRiskDescriptor, options?: RegisterToolOptions): ToolRiskDescriptor {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new AutonomyPolicyError('UNCLASSIFIED_TOOL', 'Tool descriptor must be an object with an explicit riskTier');
    }
    const name = assertNonEmptyString(descriptor.name, 'INVALID_TOOL_NAME', 'tool name');
    if (!isValidToolRiskTier(descriptor.riskTier)) {
      throw new AutonomyPolicyError(
        'UNCLASSIFIED_TOOL',
        `Tool "${name}" cannot be registered without a valid riskTier (${TOOL_RISK_TIERS.join(' | ')}); got ${String((descriptor as { riskTier?: unknown }).riskTier)}`,
        { toolName: name, receivedRiskTier: (descriptor as { riskTier?: unknown }).riskTier },
      );
    }
    if (this.tools.has(name) && options?.allowOverride !== true) {
      throw new AutonomyPolicyError('DUPLICATE_TOOL', `Tool "${name}" is already registered`, { toolName: name });
    }
    const frozen: ToolRiskDescriptor = Object.freeze({
      name,
      riskTier: descriptor.riskTier,
      ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
      ...(descriptor.consequentialKind !== undefined ? { consequentialKind: descriptor.consequentialKind } : {}),
      ...(descriptor.alwaysRequireApproval === true ? { alwaysRequireApproval: true } : {}),
      ...(descriptor.summarizeArgs ? { summarizeArgs: descriptor.summarizeArgs } : {}),
      ...(descriptor.describeExpectedEffect ? { describeExpectedEffect: descriptor.describeExpectedEffect } : {}),
    });
    this.tools.set(name, frozen);
    return frozen;
  }

  registerMany(descriptors: readonly ToolRiskDescriptor[], options?: RegisterToolOptions): void {
    for (const d of descriptors) this.registerTool(d, options);
  }

  getTool(name: string): ToolRiskDescriptor | undefined {
    return this.tools.get(name);
  }

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  listTools(): readonly ToolRiskDescriptor[] {
    return Object.freeze([...this.tools.values()]);
  }
}

/**
 * Canonical risk-tier classifications for built-in CAD, MCP, and manufacturing tools.
 * Every manufacturing output, file export, delete, and external transfer tool is
 * strictly classified as `'consequential'`.
 */
export const BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS: readonly ToolRiskDescriptor[] = Object.freeze([
  // Read-only inspection / validation / analysis tools
  { name: 'doc_open', riskTier: 'read', description: 'Open an existing document into read context' },
  { name: 'check', riskTier: 'read', description: 'Evaluate manifold validity, mass properties, and bounding box' },
  { name: 'export_snapshot', riskTier: 'read', description: 'Read compact document graph, bodies, faces, and edges' },
  { name: 'commands_schemas', riskTier: 'read', description: 'Return machine-readable JSON Schemas for CAD/MCP commands' },
  { name: 'render_preview', riskTier: 'read', description: 'Render orthographic four-view preview of the current geometry' },
  { name: 'compare_picture', riskTier: 'read', description: 'Compare rendered model silhouette against reference image' },
  { name: 'workspace_list', riskTier: 'read', description: 'List .bcad documents in the active MCP workspace directory' },
  { name: 'studio_selection', riskTier: 'read', description: 'Read currently selected faces, edges, bodies, and instances' },
  { name: 'analyze_fea', riskTier: 'read', description: 'Run linear static structural Hex8 FEA analysis on the active body' },
  { name: 'analyze_thermal', riskTier: 'read', description: 'Run steady-state or transient 3D thermal conduction analysis' },
  { name: 'analyze_dfm', riskTier: 'read', description: 'Audit solid B-rep body for manufacturability and wall thickness' },
  { name: 'analyze_tolerance', riskTier: 'read', description: 'Compute worst-case, RSS, Monte Carlo, and Cp/Cpk tolerance stackup' },
  { name: 'check_design_rules', riskTier: 'read', description: 'Run deterministic assembly design-rules checks' },
  { name: 'inspect_entity_provenance', riskTier: 'read', description: 'Trace persistent 3D face or edge back to upstream features' },
  { name: 'skill_reference', riskTier: 'read', description: 'List or load focused BaroCSS CAD engineering skill guides' },
  { name: 'list_registered_commands', riskTier: 'read', description: 'List all commands registered in CadCommandRegistry' },
  { name: 'render_job_status', riskTier: 'read', description: 'Query status and progress of an asynchronous render job' },
  { name: 'view_pick', riskTier: 'read', description: 'Cast a ray against the active solid to inspect hit face/edge/point' },
  { name: 'inspect_design_forms', riskTier: 'read', description: 'Return embedded declarative JSON design forms in the document' },
  { name: 'get_physical_overrides', riskTier: 'read', description: 'List COTS physicalOverride and collisionOverride records' },
  { name: 'contact.list', riskTier: 'read', description: 'List configured assembly contact sets and pairs' },
  { name: 'inspect_trusted_cache', riskTier: 'read', description: 'Inspect trusted geometry cache state for a .bcad file' },
  { name: 'plugin_inspect', riskTier: 'read', description: 'Read bounded metadata from a plugin archive without executing it' },
  { name: 'compare_bodies', riskTier: 'read', description: 'Compare two 3D B-Rep bodies via bidirectional geometric diff' },
  { name: 'mesh_check', riskTier: 'read', description: 'Inspect an external STL or OBJ mesh for holes and non-manifold edges' },
  { name: 'pcb_fit_check', riskTier: 'read', description: 'Check PCB-to-enclosure fit against mounting and clearance rules' },
  { name: 'pcb_revision_diff', riskTier: 'read', description: 'Compare two PCB StudioDoc revisions for board/hole/component deltas' },
  { name: 'describe', riskTier: 'read', description: 'Inspect document topology, features, dimensions, and kernel/grammar/shader capability limits (query_limits)' },
  { name: 'query', riskTier: 'read', description: 'Query geometry, mass, clearance, entity properties, and single-part Gate G0/G2 integrity inspection (inspect_part)' },
  { name: 'assembly', riskTier: 'read', description: 'Inspect assembly joints, air-gap clearance, and solid overlap Gate G1 verdicts (measure_joints)' },
  { name: 'image', riskTier: 'read', description: 'Compare RT/PT/REF ROI crop luminance drift and Laplacian HF aliasing Gate G3 verdicts (compare_crops)' },
  { name: 'assembly_list_mates', riskTier: 'read', description: 'List assembly mates and DOF status' },
  { name: 'robot_list_joints', riskTier: 'read', description: 'List robot kinematic joints and limits' },
  { name: 'robot_continuum_query', riskTier: 'read', description: 'Query tendon-driven or flexure continuum FK, IK, bent-pose interference, and export honesty' },
  { name: 'get_joints', riskTier: 'read', description: 'Read articulated robot joint definitions and limits' },
  { name: 'forward_kinematics', riskTier: 'read', description: 'Evaluate robot forward kinematics at a joint configuration' },
  { name: 'robot_ik', riskTier: 'read', description: 'Solve rigid-body robot inverse kinematics for a target link or named tool frame pose' },
  { name: 'link_inertia', riskTier: 'read', description: 'Compute robot link mass and inertia properties' },
  { name: 'gravity_torques', riskTier: 'read', description: 'Compute static gravity compensation torques' },
  { name: 'motion_torques', riskTier: 'read', description: 'Compute inverse-dynamics motion torques along a trajectory' },
  { name: 'sweep_path', riskTier: 'read', description: 'Certify a straight joint-space robot move for link-to-link collisions via conservative advancement' },
  { name: 'size_actuators', riskTier: 'read', description: 'Size motor and reducer pairs per turning joint over a repeated move cycle' },
  { name: 'check_path', riskTier: 'read', description: 'Check robot trajectory clearances and joint limit violations' },
  { name: 'play_motion', riskTier: 'read', description: 'Sample a stored robot motion evenly over its duration for joint values and link placements' },
  { name: 'robot_sequence_verify', riskTier: 'read', description: 'Verify a multi-robot cooperative task sequence via kinematic replay, rigid grasp tracking, and interference checks' },
  { name: 'manufacturing_validate', riskTier: 'read', description: 'Validate printability, wall thickness, and DFM rules' },
  { name: 'proposal_preview', riskTier: 'read', description: 'Inspect diff, checks, reference health, and optional render preview for a staged proposal' },
  { name: 'checkpoint_diff', riskTier: 'read', description: 'Compute structured diff between a named checkpoint and the live document or another checkpoint' },
  { name: 'ticket_list', riskTier: 'read', description: 'List operator tickets with revision staleness and deadline timeliness summaries' },
  { name: 'ticket_get', riskTier: 'read', description: 'Inspect an operator ticket with full hash-chained trace reconstruction and integrity check' },
  { name: 'ticket_verdict', riskTier: 'read', description: 'Evaluate deterministic nominal-vs-measured delta, tolerance verdict, and staleness for an operator ticket' },

  // Proposal tools (non-mutating reviewable suggestions)
  { name: 'proposals', riskTier: 'propose', description: 'Create or inspect reviewable modeling proposals' },
  { name: 'modeling_propose', riskTier: 'propose', description: 'Propose candidate modeling edits for human review' },
  { name: 'propose_edit', riskTier: 'propose', description: 'Propose a scoped document edit without applying it' },
  { name: 'proposal_create', riskTier: 'propose', description: 'Stage ops or run_script source as a reviewable proposal without mutating the live document' },
  { name: 'proposal_discard', riskTier: 'propose', description: 'Discard a staged proposal without mutating the live document' },
  { name: 'checkpoint_create', riskTier: 'propose', description: 'Capture a named rollback checkpoint snapshot in session transaction history' },

  // Document mutation tools (reversible in-session document edits)
  { name: 'doc_create', riskTier: 'mutate_doc', description: 'Create or initialize a parametric workspace document' },
  { name: 'proposal_commit', riskTier: 'mutate_doc', description: 'Rebase or commit a staged work transaction proposal to the live session document' },
  { name: 'checkpoint_restore', riskTier: 'mutate_doc', description: 'Restore the live session document to a named rollback checkpoint' },
  { name: 'feature_add', riskTier: 'mutate_doc', description: 'Append sketch or 3D solid feature to the document' },
  { name: 'feature_modify', riskTier: 'mutate_doc', description: 'Edit or suppress an existing document feature' },
  { name: 'parameter_set', riskTier: 'mutate_doc', description: 'Update driving parametric variables in the document' },
  { name: 'import_step', riskTier: 'mutate_doc', description: 'Import a STEP solid into the active session document' },
  { name: 'replay_script', riskTier: 'mutate_doc', description: 'Replay a deterministic timeline or build script into the session document' },
  { name: 'move_edge', riskTier: 'mutate_doc', description: 'Commit a direct edge manipulation node to the document' },
  { name: 'move_face', riskTier: 'mutate_doc', description: 'Commit a direct planar face push/pull or transform to the document' },
  { name: 'resize_cylinder', riskTier: 'mutate_doc', description: 'Resize a cylindrical hole or boss face directly' },
  { name: 'edit_upstream_feature', riskTier: 'mutate_doc', description: 'Edit an upstream feature parameter from a 3D entity reference' },
  { name: 'batch', riskTier: 'mutate_doc', description: 'Execute atomic multi-step document modeling operations' },
  { name: 'promote_entity', riskTier: 'mutate_doc', description: 'Promote a topological V-E-F-B entity into a new parametric feature' },
  { name: 'inverse_edit', riskTier: 'mutate_doc', description: 'Route a direct face/edge delta through InverseEditResolver' },
  { name: 'delete_face_heal', riskTier: 'mutate_doc', description: 'Remove solid faces and analytically heal adjacent surfaces in the document' },
  { name: 'run_command_script', riskTier: 'mutate_doc', description: 'Execute a declarative JSON Command Script against the session document' },
  { name: 'run_script', riskTier: 'mutate_doc', description: 'Execute sandboxed BaroCAD modeling script with read-only geometry queries' },
  { name: 'eval_script', riskTier: 'mutate_doc', description: 'Run single-pass BaroCAD script evaluation with topology diagnostics, semantic hints, failure signature, and optional transactional commit' },
  { name: 'render_job_start', riskTier: 'mutate_doc', description: 'Start an asynchronous headless PNG render job in session state' },
  { name: 'render_job_cancel', riskTier: 'mutate_doc', description: 'Cancel a queued or running asynchronous render job' },
  { name: 'apply_design_form', riskTier: 'mutate_doc', description: 'Validate and apply design form parameter values to the document' },
  { name: 'set_physical_override', riskTier: 'mutate_doc', description: 'Set or clear validated COTS physicalOverride metadata on the document' },
  { name: 'contact.enable_sets', riskTier: 'mutate_doc', description: 'Enable or disable assembly contact sets on the document' },
  { name: 'contact.add_pair', riskTier: 'mutate_doc', description: 'Add a contact pair to an assembly contact set' },
  { name: 'insert_linked_design', riskTier: 'mutate_doc', description: 'Insert a linked external part or sub-assembly occurrence' },
  { name: 'set_occurrence_configuration', riskTier: 'mutate_doc', description: 'Rebind an assembly occurrence to another configuration' },
  { name: 'relink_occurrence', riskTier: 'mutate_doc', description: 'Replace a linked assembly occurrence target safely' },
  { name: 'refresh_linked_designs', riskTier: 'mutate_doc', description: 'Refresh linked occurrences from updated workspace definitions' },
  { name: 'plugin_namespace_data', riskTier: 'mutate_doc', description: 'Read or mutate plugin-scoped namespace byte payloads in the document' },
  { name: 'pcb_import', riskTier: 'mutate_doc', description: 'Import a KiCad .kicad_pcb board into the session StudioDoc' },
  { name: 'features', riskTier: 'mutate_doc', description: 'Mutate parametric feature tree nodes' },
  { name: 'model', riskTier: 'mutate_doc', description: 'Apply direct modeling operation to the document' },
  { name: 'assembly_add_mate', riskTier: 'mutate_doc', description: 'Add an assembly mate constraint to the document' },
  { name: 'assembly_insert_instance', riskTier: 'mutate_doc', description: 'Insert a component instance into the assembly' },
  { name: 'optimize_goal_seek', riskTier: 'mutate_doc', description: 'Update driving parameter to satisfy a target goal' },
  { name: 'optimize_multivariate', riskTier: 'mutate_doc', description: 'Update multiple parameters via constrained optimization' },
  { name: 'optimize_pareto_sweep', riskTier: 'mutate_doc', description: 'Run parametric Pareto design sweep and optionally commit selected candidate parameters to the document' },
  { name: 'manufacturing_generate', riskTier: 'mutate_doc', description: 'Generate manufacturing setup or print bed layout in the document' },
  { name: 'set_pose', riskTier: 'mutate_doc', description: 'Set robot joint configuration in the active simulation document' },
  { name: 'set_joints', riskTier: 'mutate_doc', description: 'Set robot base link and joint limits or ratings in the active document' },
  { name: 'set_frames', riskTier: 'mutate_doc', description: 'Add, replace, or remove robot tool and sensor frames in the active document' },
  { name: 'set_waypoint', riskTier: 'mutate_doc', description: 'Add, update, or remove waypoints and motion limits on a stored robot motion' },
  { name: 'robot_sequence_declare', riskTier: 'mutate_doc', description: 'Validate and store a multi-robot cooperative task sequence in the session document' },
  { name: 'bom_sourcing', riskTier: 'mutate_doc', description: 'Attach BOM vendor sourcing records, compare specs, query substitute approval status, and export purchase CSV' },
  { name: 'ticket_collect', riskTier: 'mutate_doc', description: 'Record a human operator physical measurement into a pinned operator ticket and evaluate its verdict' },
  { name: 'ticket_transition', riskTier: 'mutate_doc', description: 'Explicitly transition an operator ticket lifecycle state (start, overdue, expire, cancel)' },

  // Consequential actions (manufacturing output, file export, save, delete, plugin exec/install, external transfer)
  { name: 'doc_save', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Persist document file to disk' },
  { name: 'save_with_cache', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Save document and cache bundle to disk' },
  { name: 'export_step', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export exact B-Rep solid as STEP manufacturing file' },
  { name: 'export_stl', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export tessellated mesh as STL manufacturing file' },
  { name: 'export_asset', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export solid to STEP, STL, GLB, SVG, DXF, PDF, or PBR asset files' },
  { name: 'export_drawing', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export deterministic 2D SVG, PDF 1.4, or DXF engineering drawing' },
  { name: 'export_script', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Export document timeline or build script to a file' },
  { name: 'export_command_script', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Export parametric timeline as a JSON Command Script artifact' },
  { name: 'render_job_export', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Write rendered PNG artifact from a completed render job to disk' },
  { name: 'export_variants', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Batch-export design table variant manufacturing artifacts to disk' },
  { name: 'mesh_repair', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Repair and write an external STL or OBJ triangle mesh file' },
  { name: 'mesh_quad_gate', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Diagnose, optionally auto-repair, and export a converted quad .obj mesh artifact' },
  { name: 'plugin_install', riskTier: 'consequential', consequentialKind: 'external_transfer', description: 'Install a WASM plugin into the session approval store' },
  { name: 'plugin_run', riskTier: 'consequential', consequentialKind: 'external_transfer', description: 'Execute a sandboxed WASM plugin entrypoint' },
  { name: 'export_3mf', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export multi-body print package as 3MF file' },
  { name: 'export_dxf', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export 2D laser/CNC cutting profile as DXF file' },
  { name: 'export_pdf', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Export engineering drawing sheet as PDF file' },
  { name: 'export_glb', riskTier: 'consequential', consequentialKind: 'file_export', description: 'Export 3D visualization asset as GLB file' },
  { name: 'export_manufacturing_pack', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export full manufacturing bundle (STEP/3MF/BOM/drawing)' },
  { name: 'manufacturing_export', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Write manufacturing output artifact for fabrication' },
  { name: 'robot_export_urdf', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export articulated robot URDF and mesh bundle' },
  { name: 'export_urdf', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export robot URDF description and mesh artifacts' },
  { name: 'export_mjcf', riskTier: 'consequential', consequentialKind: 'manufacturing_export', description: 'Export robot MJCF simulation model and mesh artifacts' },
  { name: 'delete_body', riskTier: 'consequential', consequentialKind: 'delete', description: 'Permanently delete a body from the workspace' },
  { name: 'delete_document', riskTier: 'consequential', consequentialKind: 'delete', description: 'Permanently delete a saved CAD document' },
  { name: 'external_transfer', riskTier: 'consequential', consequentialKind: 'external_transfer', description: 'Transmit CAD or manufacturing artifacts to an external endpoint' },
  { name: 'ticket_issue', riskTier: 'consequential', consequentialKind: 'external_transfer', description: 'Issue a safety-checked physical operator ticket delegating print, measure, assemble, or probe work to a human operator' },
]);

export function createDefaultAutonomyToolRegistry(): AutonomyToolRegistry {
  const registry = new AutonomyToolRegistry();
  registry.registerMany(BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS);
  return registry;
}

function getInternalState(session: AutonomySession): InternalSessionState {
  const state = SESSION_STATE.get(session);
  if (!state) {
    throw new AutonomyPolicyError('INVALID_SESSION_ID', 'Invalid or forged AutonomySession handle');
  }
  return state;
}

function appendAudit(
  state: InternalSessionState,
  entry: Omit<AutonomyAuditEntry, 'seq' | 'sessionId' | 'isoTimestamp'>,
): AutonomyAuditEntry {
  state.auditSeq += 1;
  const full: AutonomyAuditEntry = Object.freeze({
    seq: state.auditSeq,
    sessionId: state.id,
    isoTimestamp: new Date(entry.timestamp).toISOString(),
    ...entry,
  });
  state.auditLog.push(full);
  return full;
}

function snapshotApproval(record: MutablePendingApproval): PendingApprovalSnapshot {
  return Object.freeze({
    approvalId: record.approvalId,
    sessionId: record.sessionId,
    toolName: record.toolName,
    riskTier: record.riskTier,
    requiredSessionTier: record.requiredSessionTier,
    currentSessionTier: record.currentSessionTier,
    requestedBy: record.requestedBy,
    requestedAt: record.requestedAt,
    expiresAt: record.expiresAt,
    argSummary: record.argSummary,
    expectedEffect: record.expectedEffect,
    status: record.status,
    ...(record.decidedBy !== undefined ? { decidedBy: record.decidedBy } : {}),
    ...(record.decidedAt !== undefined ? { decidedAt: record.decidedAt } : {}),
    ...(record.decisionNote !== undefined ? { decisionNote: record.decisionNote } : {}),
    ...(record.executedAt !== undefined ? { executedAt: record.executedAt } : {}),
  });
}

function expireRecordIfStale(
  state: InternalSessionState,
  record: MutablePendingApproval,
  now: number,
  actor = 'system:expiration',
): AutonomyAuditEntry | null {
  if ((record.status === 'pending' || record.status === 'approved') && now >= record.expiresAt) {
    record.status = 'expired';
    return appendAudit(state, {
      event: 'approval_expired',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId: record.approvalId,
      expiresAt: record.expiresAt,
      outcome: 'expired_not_executed',
    });
  }
  return null;
}

/**
 * Starts a new agent autonomy session. Always initializes at `'observe_only'` by default;
 * starting at a higher tier requires an explicit `escalationReason` and is audited as an
 * explicit escalation from `'observe_only'`.
 */
export function createAutonomySession(options: CreateAutonomySessionOptions): AutonomySession {
  const sessionId = assertNonEmptyString(options?.sessionId, 'INVALID_SESSION_ID', 'sessionId');
  const actor = assertNonEmptyString(options?.actor, 'INVALID_ACTOR', 'actor');
  const now = resolveTimestamp(options?.now);
  const defaultApprovalTtlMs = resolvePositiveTtl(options?.defaultApprovalTtlMs, DEFAULT_APPROVAL_TTL_MS);
  const registry = options?.registry ?? createDefaultAutonomyToolRegistry();

  const requestedTier = options?.initialTier ?? DEFAULT_SESSION_AUTONOMY_TIER;
  if (!isValidSessionAutonomyTier(requestedTier)) {
    throw new AutonomyPolicyError(
      'INVALID_SESSION_TIER',
      `Invalid session autonomy tier "${String(requestedTier)}" (expected ${SESSION_AUTONOMY_TIERS.join(' | ')})`,
    );
  }
  if (requestedTier !== DEFAULT_SESSION_AUTONOMY_TIER) {
    assertNonEmptyString(
      options?.escalationReason,
      'EXPLICIT_ESCALATION_REQUIRED',
      'escalationReason when initializing above observe_only',
    );
  }

  const state: InternalSessionState = {
    id: sessionId,
    tier: DEFAULT_SESSION_AUTONOMY_TIER,
    registry,
    defaultApprovalTtlMs,
    approvalSeq: 0,
    auditSeq: 0,
    pending: new Map(),
    auditLog: [],
  };

  appendAudit(state, {
    event: 'session_started',
    timestamp: now,
    actor,
    sessionTier: DEFAULT_SESSION_AUTONOMY_TIER,
    outcome: 'started',
  });

  const session: AutonomySession = Object.freeze({
    get id() { return state.id; },
    get tier() { return state.tier; },
    get registry() { return state.registry; },
    get defaultApprovalTtlMs() { return state.defaultApprovalTtlMs; },
  });
  SESSION_STATE.set(session, state);

  if (requestedTier !== DEFAULT_SESSION_AUTONOMY_TIER) {
    escalateSessionTier(session, requestedTier, actor, options.escalationReason!, now);
  }
  return session;
}

export function getSessionTier(session: AutonomySession): SessionAutonomyTier {
  return getInternalState(session).tier;
}

/** Explicitly escalates a session's autonomy tier with mandatory actor and reason, recorded in the audit log. */
export function escalateSessionTier(
  session: AutonomySession,
  nextTier: SessionAutonomyTier,
  actor: string,
  reason: string,
  now?: number,
): AutonomyAuditEntry {
  const state = getInternalState(session);
  if (!isValidSessionAutonomyTier(nextTier)) {
    throw new AutonomyPolicyError('INVALID_SESSION_TIER', `Invalid session tier "${String(nextTier)}"`);
  }
  const cleanActor = assertNonEmptyString(actor, 'INVALID_ACTOR', 'actor');
  const cleanReason = assertNonEmptyString(reason, 'EXPLICIT_ESCALATION_REQUIRED', 'escalation reason');
  const ts = resolveTimestamp(now);
  const curRank = RISK_RANK[SESSION_MAX_RISK[state.tier]];
  const nextRank = RISK_RANK[SESSION_MAX_RISK[nextTier]];
  if (nextRank <= curRank) {
    throw new AutonomyPolicyError(
      'INVALID_TIER_TRANSITION',
      `Cannot escalate session tier from "${state.tier}" to "${nextTier}" (target tier must be strictly higher)`,
      { currentTier: state.tier, nextTier },
    );
  }
  const previousTier = state.tier;
  state.tier = nextTier;
  return appendAudit(state, {
    event: 'tier_escalated',
    timestamp: ts,
    actor: cleanActor,
    previousTier,
    sessionTier: nextTier,
    reason: cleanReason,
    outcome: 'escalated',
  });
}

/** Explicitly lowers a session's autonomy tier with actor and reason, recorded in the audit log. */
export function deescalateSessionTier(
  session: AutonomySession,
  nextTier: SessionAutonomyTier,
  actor: string,
  reason: string,
  now?: number,
): AutonomyAuditEntry {
  const state = getInternalState(session);
  if (!isValidSessionAutonomyTier(nextTier)) {
    throw new AutonomyPolicyError('INVALID_SESSION_TIER', `Invalid session tier "${String(nextTier)}"`);
  }
  const cleanActor = assertNonEmptyString(actor, 'INVALID_ACTOR', 'actor');
  const cleanReason = assertNonEmptyString(reason, 'INVALID_REASON', 'deescalation reason');
  const ts = resolveTimestamp(now);
  const curRank = RISK_RANK[SESSION_MAX_RISK[state.tier]];
  const nextRank = RISK_RANK[SESSION_MAX_RISK[nextTier]];
  if (nextRank >= curRank) {
    throw new AutonomyPolicyError(
      'INVALID_TIER_TRANSITION',
      `Cannot deescalate session tier from "${state.tier}" to "${nextTier}" (target tier must be strictly lower)`,
      { currentTier: state.tier, nextTier },
    );
  }
  const previousTier = state.tier;
  state.tier = nextTier;
  return appendAudit(state, {
    event: 'tier_deescalated',
    timestamp: ts,
    actor: cleanActor,
    previousTier,
    sessionTier: nextTier,
    reason: cleanReason,
    outcome: 'deescalated',
  });
}

function prepareToolCall(
  state: InternalSessionState,
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>> | undefined,
  actor: string,
  expectedEffectOverride: string | undefined,
  approvalTtlMs: number | undefined,
  now: number,
):
  | { readonly kind: 'refused'; readonly outcome: ToolInvocationOutcome<never> }
  | { readonly kind: 'approval_required'; readonly outcome: ToolInvocationOutcome<never> }
  | {
      readonly kind: 'allow';
      readonly tool: ToolRiskDescriptor;
      readonly frozenArgs: Readonly<Record<string, unknown>>;
      readonly argSummary: string;
      readonly expectedEffect: string;
    } {
  const cleanName = typeof toolName === 'string' ? toolName.trim() : '';
  const tool = cleanName ? state.registry.getTool(cleanName) : undefined;
  if (!tool) {
    const message = `Refused unregistered or unclassified tool "${cleanName || '(empty)'}"`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: cleanName || '(empty)',
      code: 'UNREGISTERED_TOOL',
      reason: message,
      outcome: 'refused',
    });
    return {
      kind: 'refused',
      outcome: { status: 'refused', code: 'UNREGISTERED_TOOL', toolName: cleanName || '(empty)', message, auditEntry },
    };
  }

  const frozenArgs = deepCloneAndFreeze(rawArgs ?? {});
  const argSummary = tool.summarizeArgs ? tool.summarizeArgs(frozenArgs) : buildDefaultArgSummary(frozenArgs);
  const expectedEffect =
    expectedEffectOverride && expectedEffectOverride.trim().length > 0
      ? expectedEffectOverride.trim()
      : tool.describeExpectedEffect
        ? tool.describeExpectedEffect(frozenArgs)
        : buildDefaultExpectedEffect(tool);

  const allowed = !tool.alwaysRequireApproval && isToolAllowedInSessionTier(tool.riskTier, state.tier);
  if (allowed) {
    return { kind: 'allow', tool, frozenArgs, argSummary, expectedEffect };
  }

  const ttlMs = resolvePositiveTtl(approvalTtlMs, state.defaultApprovalTtlMs);
  state.approvalSeq += 1;
  const approvalId = `apr_${state.id}_${state.approvalSeq}`;
  const expiresAt = now + ttlMs;
  const requiredSessionTier = requiredSessionTierForRisk(tool.riskTier);
  const record: MutablePendingApproval = {
    approvalId,
    sessionId: state.id,
    toolName: tool.name,
    riskTier: tool.riskTier,
    requiredSessionTier,
    currentSessionTier: state.tier,
    requestedBy: actor,
    requestedAt: now,
    expiresAt,
    argSummary,
    expectedEffect,
    argsSnapshot: frozenArgs,
    status: 'pending',
  };
  state.pending.set(approvalId, record);

  const auditEntry = appendAudit(state, {
    event: 'approval_requested',
    timestamp: now,
    actor,
    sessionTier: state.tier,
    toolName: tool.name,
    riskTier: tool.riskTier,
    approvalId,
    argSummary,
    expectedEffect,
    expiresAt,
    outcome: 'approval_required',
  });

  return {
    kind: 'approval_required',
    outcome: {
      status: 'approval_required',
      approvalId,
      toolName: tool.name,
      riskTier: tool.riskTier,
      requiredSessionTier,
      currentSessionTier: state.tier,
      argSummary,
      expectedEffect,
      expiresAt,
      auditEntry,
    },
  };
}

/** Synchronously invokes a tool under the session's autonomy policy. Above-tier calls queue for approval without executing. */
export function invokeToolWithAutonomy<TResult>(
  session: AutonomySession,
  request: ToolInvocationRequest<TResult>,
): ToolInvocationOutcome<TResult> {
  const state = getInternalState(session);
  const actor = assertNonEmptyString(request.actor, 'INVALID_ACTOR', 'actor');
  const now = resolveTimestamp(request.now);
  const prep = prepareToolCall(
    state,
    request.toolName,
    request.args,
    actor,
    request.expectedEffect,
    request.approvalTtlMs,
    now,
  );
  if (prep.kind !== 'allow') return prep.outcome;

  try {
    const result = request.execute(prep.frozenArgs);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: prep.tool.name,
      riskTier: prep.tool.riskTier,
      argSummary: prep.argSummary,
      expectedEffect: prep.expectedEffect,
      outcome: 'executed',
    });
    return { status: 'executed', toolName: prep.tool.name, riskTier: prep.tool.riskTier, result, auditEntry };
  } catch (err) {
    const error = formatErrorMessage(err);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: prep.tool.name,
      riskTier: prep.tool.riskTier,
      argSummary: prep.argSummary,
      expectedEffect: prep.expectedEffect,
      reason: error,
      outcome: 'execution_failed',
    });
    return { status: 'execution_failed', toolName: prep.tool.name, riskTier: prep.tool.riskTier, error, auditEntry };
  }
}

/** Asynchronously invokes a tool under the session's autonomy policy. Above-tier calls queue for approval without executing. */
export async function invokeToolWithAutonomyAsync<TResult>(
  session: AutonomySession,
  request: AsyncToolInvocationRequest<TResult>,
): Promise<ToolInvocationOutcome<TResult>> {
  const state = getInternalState(session);
  const actor = assertNonEmptyString(request.actor, 'INVALID_ACTOR', 'actor');
  const now = resolveTimestamp(request.now);
  const prep = prepareToolCall(
    state,
    request.toolName,
    request.args,
    actor,
    request.expectedEffect,
    request.approvalTtlMs,
    now,
  );
  if (prep.kind !== 'allow') return prep.outcome;

  try {
    const result = await request.execute(prep.frozenArgs);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: prep.tool.name,
      riskTier: prep.tool.riskTier,
      argSummary: prep.argSummary,
      expectedEffect: prep.expectedEffect,
      outcome: 'executed',
    });
    return { status: 'executed', toolName: prep.tool.name, riskTier: prep.tool.riskTier, result, auditEntry };
  } catch (err) {
    const error = formatErrorMessage(err);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor,
      sessionTier: state.tier,
      toolName: prep.tool.name,
      riskTier: prep.tool.riskTier,
      argSummary: prep.argSummary,
      expectedEffect: prep.expectedEffect,
      reason: error,
      outcome: 'execution_failed',
    });
    return { status: 'execution_failed', toolName: prep.tool.name, riskTier: prep.tool.riskTier, error, auditEntry };
  }
}

function refuseDecision(
  state: InternalSessionState,
  approvalId: string,
  actor: string,
  timestamp: number,
  code: AutonomyPolicyErrorCode,
  message: string,
  record?: MutablePendingApproval,
): ApprovalDecisionResult {
  const auditEntry = appendAudit(state, {
    event: 'tool_refused',
    timestamp,
    actor,
    sessionTier: state.tier,
    approvalId,
    ...(record ? { toolName: record.toolName, riskTier: record.riskTier } : {}),
    code,
    reason: message,
    outcome: 'decision_refused',
  });
  return {
    ok: false,
    code,
    message,
    ...(record ? { approval: snapshotApproval(record) } : {}),
    auditEntry,
  };
}

/** Human approval of a pending above-tier call. Refuses expired, rejected, or already-used requests. */
export function approvePendingCall(
  session: AutonomySession,
  approvalId: string,
  actor: string,
  now?: number,
  note?: string,
): ApprovalDecisionResult {
  const state = getInternalState(session);
  const cleanActor = assertNonEmptyString(actor, 'INVALID_ACTOR', 'approver actor');
  const ts = resolveTimestamp(now);
  const record = state.pending.get(approvalId);
  if (!record) {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_NOT_FOUND',
      `Approval "${approvalId}" does not exist in session "${state.id}"`,
    );
  }
  const expAudit = expireRecordIfStale(state, record, ts, cleanActor);
  if (expAudit || record.status === 'expired') {
    return {
      ok: false,
      code: 'APPROVAL_EXPIRED',
      message: `Approval "${approvalId}" expired at ${record.expiresAt} and cannot be approved or executed`,
      approval: snapshotApproval(record),
      ...(expAudit ? { auditEntry: expAudit } : {}),
    };
  }
  if (record.status === 'rejected') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_REJECTED',
      `Approval "${approvalId}" was already rejected by "${record.decidedBy ?? 'unknown'}"`,
      record,
    );
  }
  if (record.status === 'consumed') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_ALREADY_USED',
      `Approval "${approvalId}" was already consumed`,
      record,
    );
  }
  if (record.status === 'approved') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_ALREADY_APPROVED',
      `Approval "${approvalId}" was already approved by "${record.decidedBy ?? 'unknown'}"`,
      record,
    );
  }

  record.status = 'approved';
  record.decidedBy = cleanActor;
  record.decidedAt = ts;
  if (note && note.trim().length > 0) record.decisionNote = note.trim();

  const auditEntry = appendAudit(state, {
    event: 'approval_granted',
    timestamp: ts,
    actor: cleanActor,
    sessionTier: state.tier,
    toolName: record.toolName,
    riskTier: record.riskTier,
    approvalId: record.approvalId,
    ...(record.decisionNote ? { reason: record.decisionNote } : {}),
    outcome: 'approved',
  });
  return { ok: true, approval: snapshotApproval(record), auditEntry };
}

/** Human rejection of a pending above-tier call. Prevents execution permanently. */
export function rejectPendingCall(
  session: AutonomySession,
  approvalId: string,
  actor: string,
  reason: string,
  now?: number,
): ApprovalDecisionResult {
  const state = getInternalState(session);
  const cleanActor = assertNonEmptyString(actor, 'INVALID_ACTOR', 'reviewer actor');
  const cleanReason = assertNonEmptyString(reason, 'INVALID_REASON', 'rejection reason');
  const ts = resolveTimestamp(now);
  const record = state.pending.get(approvalId);
  if (!record) {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_NOT_FOUND',
      `Approval "${approvalId}" does not exist in session "${state.id}"`,
    );
  }
  const expAudit = expireRecordIfStale(state, record, ts, cleanActor);
  if (expAudit || record.status === 'expired') {
    return {
      ok: false,
      code: 'APPROVAL_EXPIRED',
      message: `Approval "${approvalId}" expired at ${record.expiresAt}`,
      approval: snapshotApproval(record),
      ...(expAudit ? { auditEntry: expAudit } : {}),
    };
  }
  if (record.status === 'rejected') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_REJECTED',
      `Approval "${approvalId}" was already rejected`,
      record,
    );
  }
  if (record.status === 'consumed') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_ALREADY_USED',
      `Approval "${approvalId}" was already consumed`,
      record,
    );
  }
  if (record.status === 'approved') {
    return refuseDecision(
      state,
      approvalId,
      cleanActor,
      ts,
      'APPROVAL_ALREADY_APPROVED',
      `Approval "${approvalId}" was already approved`,
      record,
    );
  }

  record.status = 'rejected';
  record.decidedBy = cleanActor;
  record.decidedAt = ts;
  record.decisionNote = cleanReason;

  const auditEntry = appendAudit(state, {
    event: 'approval_rejected',
    timestamp: ts,
    actor: cleanActor,
    sessionTier: state.tier,
    toolName: record.toolName,
    riskTier: record.riskTier,
    approvalId: record.approvalId,
    reason: cleanReason,
    outcome: 'rejected',
  });
  return { ok: true, approval: snapshotApproval(record), auditEntry };
}

function claimApprovedRecord(
  state: InternalSessionState,
  approvalId: string,
  actorOverride: string | undefined,
  now: number,
):
  | { readonly ok: true; readonly record: MutablePendingApproval; readonly executorActor: string; readonly approvedBy: string }
  | { readonly ok: false; readonly outcome: ApprovedExecutionOutcome<never> } {
  const record = state.pending.get(approvalId);
  const fallbackActor = actorOverride && actorOverride.trim().length > 0 ? actorOverride.trim() : 'unknown';
  if (!record) {
    const message = `Approval "${approvalId}" does not exist in session "${state.id}"`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor: fallbackActor,
      sessionTier: state.tier,
      approvalId,
      code: 'APPROVAL_NOT_FOUND',
      reason: message,
      outcome: 'refused',
    });
    return { ok: false, outcome: { status: 'refused', code: 'APPROVAL_NOT_FOUND', approvalId, message, auditEntry } };
  }

  const executorActor = actorOverride && actorOverride.trim().length > 0 ? actorOverride.trim() : record.requestedBy;
  expireRecordIfStale(state, record, now, executorActor);

  if (record.status === 'expired') {
    const message = `Approval "${approvalId}" expired at ${record.expiresAt} and will not auto-execute`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor: executorActor,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId,
      expiresAt: record.expiresAt,
      code: 'APPROVAL_EXPIRED',
      reason: message,
      outcome: 'refused',
    });
    return {
      ok: false,
      outcome: { status: 'refused', code: 'APPROVAL_EXPIRED', approvalId, toolName: record.toolName, riskTier: record.riskTier, message, auditEntry },
    };
  }
  if (record.status === 'pending') {
    const message = `Approval "${approvalId}" has not been approved yet`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor: executorActor,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId,
      code: 'APPROVAL_REQUIRED',
      reason: message,
      outcome: 'refused',
    });
    return {
      ok: false,
      outcome: { status: 'refused', code: 'APPROVAL_REQUIRED', approvalId, toolName: record.toolName, riskTier: record.riskTier, message, auditEntry },
    };
  }
  if (record.status === 'rejected') {
    const message = `Approval "${approvalId}" was rejected by "${record.decidedBy ?? 'unknown'}"`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor: executorActor,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId,
      code: 'APPROVAL_REJECTED',
      reason: message,
      outcome: 'refused',
    });
    return {
      ok: false,
      outcome: { status: 'refused', code: 'APPROVAL_REJECTED', approvalId, toolName: record.toolName, riskTier: record.riskTier, message, auditEntry },
    };
  }
  if (record.status === 'consumed') {
    const message = `Approval "${approvalId}" is single-use and was already executed`;
    const auditEntry = appendAudit(state, {
      event: 'tool_refused',
      timestamp: now,
      actor: executorActor,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId,
      code: 'APPROVAL_ALREADY_USED',
      reason: message,
      outcome: 'refused',
    });
    return {
      ok: false,
      outcome: { status: 'refused', code: 'APPROVAL_ALREADY_USED', approvalId, toolName: record.toolName, riskTier: record.riskTier, message, auditEntry },
    };
  }

  // Claim single-use token BEFORE invoking execute() to prevent re-entrancy or double execution.
  record.status = 'consumed';
  record.executedAt = now;
  return { ok: true, record, executorActor, approvedBy: record.decidedBy ?? 'unknown' };
}

/** Executes a single-use human-approved call synchronously with its exact frozen argument snapshot. */
export function executeApprovedCall<TResult>(
  session: AutonomySession,
  approvalId: string,
  execute: (frozenArgs: Readonly<Record<string, unknown>>) => TResult,
  options?: ExecuteApprovedOptions,
): ApprovedExecutionOutcome<TResult> {
  const state = getInternalState(session);
  const now = resolveTimestamp(options?.now);
  const claim = claimApprovedRecord(state, approvalId, options?.actor, now);
  if (!claim.ok) return claim.outcome;

  const { record, executorActor, approvedBy } = claim;
  try {
    const result = execute(record.argsSnapshot);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor: executorActor,
      approvedBy,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId: record.approvalId,
      argSummary: record.argSummary,
      expectedEffect: record.expectedEffect,
      outcome: 'executed',
    });
    return { status: 'executed', approvalId: record.approvalId, toolName: record.toolName, riskTier: record.riskTier, approvedBy, result, auditEntry };
  } catch (err) {
    const error = formatErrorMessage(err);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor: executorActor,
      approvedBy,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId: record.approvalId,
      argSummary: record.argSummary,
      expectedEffect: record.expectedEffect,
      reason: error,
      outcome: 'execution_failed',
    });
    return { status: 'execution_failed', approvalId: record.approvalId, toolName: record.toolName, riskTier: record.riskTier, approvedBy, error, auditEntry };
  }
}

/** Executes a single-use human-approved call asynchronously with its exact frozen argument snapshot. */
export async function executeApprovedCallAsync<TResult>(
  session: AutonomySession,
  approvalId: string,
  execute: (frozenArgs: Readonly<Record<string, unknown>>) => Promise<TResult> | TResult,
  options?: ExecuteApprovedOptions,
): Promise<ApprovedExecutionOutcome<TResult>> {
  const state = getInternalState(session);
  const now = resolveTimestamp(options?.now);
  const claim = claimApprovedRecord(state, approvalId, options?.actor, now);
  if (!claim.ok) return claim.outcome;

  const { record, executorActor, approvedBy } = claim;
  try {
    const result = await execute(record.argsSnapshot);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor: executorActor,
      approvedBy,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId: record.approvalId,
      argSummary: record.argSummary,
      expectedEffect: record.expectedEffect,
      outcome: 'executed',
    });
    return { status: 'executed', approvalId: record.approvalId, toolName: record.toolName, riskTier: record.riskTier, approvedBy, result, auditEntry };
  } catch (err) {
    const error = formatErrorMessage(err);
    const auditEntry = appendAudit(state, {
      event: 'tool_executed',
      timestamp: now,
      actor: executorActor,
      approvedBy,
      sessionTier: state.tier,
      toolName: record.toolName,
      riskTier: record.riskTier,
      approvalId: record.approvalId,
      argSummary: record.argSummary,
      expectedEffect: record.expectedEffect,
      reason: error,
      outcome: 'execution_failed',
    });
    return { status: 'execution_failed', approvalId: record.approvalId, toolName: record.toolName, riskTier: record.riskTier, approvedBy, error, auditEntry };
  }
}

/** Sweeps and expires all stale pending/approved approvals (`now > expiresAt`) without executing them. */
export function expirePendingApprovals(
  session: AutonomySession,
  now?: number,
  actor = 'system:expiration',
): readonly string[] {
  const state = getInternalState(session);
  const ts = resolveTimestamp(now);
  const cleanActor = assertNonEmptyString(actor, 'INVALID_ACTOR', 'expiration actor');
  const expiredIds: string[] = [];
  for (const record of state.pending.values()) {
    if (expireRecordIfStale(state, record, ts, cleanActor)) {
      expiredIds.push(record.approvalId);
    }
  }
  return Object.freeze(expiredIds);
}

/** Returns a frozen snapshot of one approval record, or `undefined` if unknown. */
export function getPendingApproval(
  session: AutonomySession,
  approvalId: string,
): PendingApprovalSnapshot | undefined {
  const state = getInternalState(session);
  const record = state.pending.get(approvalId);
  return record ? snapshotApproval(record) : undefined;
}

/** Lists frozen snapshots of currently pending approvals (optionally sweeping expired ones first). */
export function listPendingApprovals(
  session: AutonomySession,
  now?: number,
): readonly PendingApprovalSnapshot[] {
  const state = getInternalState(session);
  if (now !== undefined) expirePendingApprovals(session, now);
  const out: PendingApprovalSnapshot[] = [];
  for (const record of state.pending.values()) {
    if (record.status === 'pending') out.push(snapshotApproval(record));
  }
  return Object.freeze(out);
}

/** Returns a frozen defensive copy of the session's immutable audit trail. */
export function getAuditLog(session: AutonomySession): readonly AutonomyAuditEntry[] {
  const state = getInternalState(session);
  return Object.freeze([...state.auditLog]);
}
