// Pure document-level workflow schema types (brief, questions, drafts, proposals, history, variability).
// Re-exported from engine/schema/* for backward compatibility.

export const BRIEF_VERSION = 1;
/** The processes a brief may name: those with rules (R6b.7; machining since CNC1, O84), and sheet metal recorded as intent. */
export const PROCESSES = ['fdm', 'sla', 'sls', 'mjf', 'injection', 'cnc-milling', 'cnc-turning', 'die-casting', 'sand-casting', 'sheet-metal'] as const;
export const BRIEF_FIELDS = ['purpose', 'process', 'material', 'quantity', 'envelope', 'interfaces', 'loads', 'finish', 'notes'] as const;

export type Process = (typeof PROCESSES)[number];
export type Basis = 'stated' | 'assumed' | 'ambiguous';
export interface Field<T> {
  value: T; basis: Basis;
  /** The user's words it comes from, quoted (required when stated by the agent). */
  source?: string;
  /** Why it was assumed, or how it can be read (assumed, ambiguous). */
  why?: string;
  /** Set by the studio when the user confirms it: stated since. */
  confirmed?: { by: 'user'; at: string };
  /** A stated field's quote checked against what the user typed this conversation (verified), or with no conversation
   * to check it against (unverified: cad-cli, cad-mcp --doc, a plain script). */
  said?: 'verified' | 'unverified';
}
export interface Envelope { x: number; y: number; z: number }
export interface Brief {
  version: typeof BRIEF_VERSION;
  purpose?: Field<string>; process?: Field<Process>; material?: Field<string>;
  quantity?: Field<number>; envelope?: Field<Envelope>; interfaces?: Field<string[]>;
  loads?: Field<string>; finish?: Field<string>; notes?: Field<string>;
}
export type BriefKey = (typeof BRIEF_FIELDS)[number];
export interface Gap { field: BriefKey; why: 'missing' | 'assumed' | 'ambiguous'; value?: unknown; ask: string }
export type BriefCode = 'BAD_FIELD' | 'STATED_KEPT' | 'NO_SOURCE' | 'SOURCE_NOT_SAID' | 'CONFIRM_IS_THE_USERS';
export interface BriefError { code: BriefCode; message: string }

export type Blocks = { field: BriefKey } | { requirement: string } | { dimension: string };
export interface Question { id: string; text: string; kind: 'choice' | 'number' | 'text'; options?: string[]; unit?: string; blocks: Blocks }
export interface Batch { n: number; questions: Question[]; status: 'open' | 'answered' | 'skipped'; /** Each question's answer as the user gave it, or null where skipped. */ answers?: Record<string, string | number | null>; at?: string }
export interface QuestionLog { version: 1; batches: Batch[] }
export type AskCode = 'TOO_MANY' | 'NOT_BLOCKING' | 'BATCHES_USED' | 'OPEN_BATCH' | 'BAD_QUESTION';

export type Drive = { kind: 'scale'; nodes: string[]; about: [number, number] } | { kind: 'height'; nodes: string[] } | { kind: 'depth'; nodes: string[] } | { kind: 'hole'; node: string; hole: number; center: [number, number] };
export interface DraftDim { name: string; label: string; value: number; basis: 'scaled' | 'from-drawing'; confirmed?: { by: 'user'; at: string }; drive: Drive }
export interface Draft { id: string; from: { image: string } | { drawing: string }; nodes: string[]; dims: DraftDim[]; note?: string; /** A drawing that declares no unit, read as mm (every size ×25.4 off if it was inches): an assumption, shown beside the dimensions. */ unitAssumed?: true }
export interface DraftSet { version: 1; drafts: Draft[] }

export interface Op { tool: string; args?: Record<string, unknown>; opId?: string }
export interface Risk { level: 'low' | 'medium' | 'high'; features_touched: number; references_broken: number; hard_requirements_changed: string[]; approval: string[] }
export interface ChecksDelta { before: Counts; after: Counts; newly_failing: string[]; newly_passing: string[] }
export interface Counts { pass: number; fail: number; unknown: number }
export interface AcceptanceEvidence { before: string; after: string }
export interface FollowUpRepairSource {
  evidence_sha256: string;
  version: string;
  part: string;
  requirements: string[];
}
export interface Proposal {
  id: string; title: string; status: 'open' | 'accepted' | 'rejected';
  by: { agent: string; model?: string }; at: string;
  prompt?: string; plan?: string; requirements?: string[];
  base: string; ops: Op[];
  base_evidence_revision?: string;
  follow_up_repair?: FollowUpRepairSource;
  orders?: string[][];
  risk: Risk; checks?: ChecksDelta;
  summary: string;
  decided?: { by: string; at: string; note?: string; model_hash?: string; left_out?: string[]; evidence_revisions?: AcceptanceEvidence };
  rebased?: { original: string; from: string; at: string; risk_was: Risk };
  merge?: { turn: string; conflicts: TurnConflict[] };
}
export type TurnCode = 'TURN_SAME_NODE' | 'TURN_NODE_GONE' | 'TURN_PARAMETER_CHANGED' | 'TURN_FIELD_CHANGED' | 'TURN_NOT_REPLAYABLE' | 'TURN_BUILDS_ON_DEFERRED' | 'TURN_SHAPE_DIFFERS' | 'TURN_STILL_EDITING';
export interface TurnConflict { op: number; tool: string; code: TurnCode; reason: string }
export type BrowserDirectApplyAction = 'first-box' | 'first-cylinder' | 'edit-extrude' | 'edit-parameter';
export interface BrowserDirectApplyAuditRecord {
  readonly profile: 'browser-authorized-direct-l2';
  readonly grantId: string;
  readonly authorizedBy: 'user';
  readonly autonomyLevel: 2 | 3 | 4;
  readonly baseRevision: string;
  readonly action: BrowserDirectApplyAction;
  readonly target: string;
  readonly values: Readonly<Record<string, number | string>>;
}
export interface HistoryEntry {
  id: string; at: string;
  kind: 'prompt' | 'change' | 'proposal' | 'rebase' | 'accept' | 'reject' | 'direct_apply' | 'compacted';
  by: { agent: string; model?: string };
  prompt?: string; plan?: string; summary?: string; requirements?: string[];
  model_hash?: string; proposal?: string; risk?: Risk;
  direct_apply?: BrowserDirectApplyAuditRecord;
  evidence_revisions?: AcceptanceEvidence;
  proposed_by?: { agent: string; model?: string }; base_was?: string;
  compacted?: { entries: number; kinds: Record<string, number>; from: string; to: string };
}

export type InputValue = number | boolean | string;
export type InputType = 'number' | 'boolean' | 'choice';
export type Binding =
  | { to: 'parameter'; part: string; parameter: string; scale?: number; offset?: number }
  | { to: 'suppress'; part: string; feature: string; when: boolean | string[] }
  | { to: 'component'; instance: string; options: Record<string, ComponentOption> }
  | { to: 'mate'; mate: string; field: 'distance' | 'angle' };
export type ComponentOption = { like: string } | { library: string; part: string; variant?: string; params?: Record<string, number> };
export interface Input {
  name: string;
  type: InputType;
  unit?: 'mm' | 'deg';
  min?: number; max?: number;
  choices?: { value: string; label?: string }[];
  default: InputValue;
  bindings: Binding[];
}
export interface Variant { name: string; values: Record<string, InputValue> }
export interface Variability { version: 1; inputs: Input[]; variants?: Variant[]; active?: string }

export const REJECTED_CANDIDATE_LEDGER_SCHEMA = 'barocss.rejected-candidate-ledger/v1' as const;
export type RejectedCandidateReason = 'gate_failed' | 'user_rejected' | 'superseded';
export type RejectedCandidateGateVerdict = 'pass' | 'fail' | 'undecided' | 'skipped' | 'none';

export interface RejectedCandidateFinding {
  readonly code: string;
  readonly message: string;
  readonly gate?: string;
  readonly entities?: readonly string[];
}

export interface RejectedCandidateGateSummary {
  readonly gate: string;
  readonly verdict: string;
  readonly findings: readonly RejectedCandidateFinding[];
}

export interface RejectedCandidateRecordBody {
  readonly schema: typeof REJECTED_CANDIDATE_LEDGER_SCHEMA;
  readonly id: string;
  readonly candidateId: string;
  readonly fingerprint: string;
  readonly baseRevision: string;
  readonly gateVerdict: RejectedCandidateGateVerdict;
  readonly findings: readonly RejectedCandidateFinding[];
  readonly gates?: readonly RejectedCandidateGateSummary[];
  readonly rejectionReason: RejectedCandidateReason;
  readonly rejectedBy?: string;
  readonly note?: string;
  readonly rejectedAt: string;
  readonly evidenceHash: string;
}

export interface RejectedCandidateRecord extends RejectedCandidateRecordBody {
  readonly digest: string;
}
