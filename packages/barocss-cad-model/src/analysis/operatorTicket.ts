/**
 * #4926 — Operator Ticket model, safety gate, revision-pinned measurement collection,
 * deterministic verdict evaluation, and hash-chained execution trace reconstruction.
 *
 * Allows a CAD agent to delegate physical human actions (`print`, `measure`, `assemble`,
 * `probe`) with explicit nominal expectations, allowable tolerance ranges, and safety limits,
 * then collect physical measurements pinned immutably to the issuance design revision and
 * measurement point.
 */
import type { StudioDoc } from '../doc/types';
import {
  OPERATOR_ATTACHMENT_KINDS,
  OPERATOR_TICKET_ACTION_KINDS,
  OPERATOR_TICKET_ACTOR_KINDS,
  OPERATOR_TICKET_COLLECTION_SCHEMA,
  OPERATOR_TICKET_LEDGER_SCHEMA,
  OPERATOR_TICKET_SCHEMA,
  OPERATOR_TICKET_STATUSES,
  OPERATOR_TICKET_VERDICT_STATUSES,
  type OperatorAttachment,
  type OperatorAttachmentKind,
  type OperatorBooleanExpected,
  type OperatorExecutionOutcome,
  type OperatorExpectedSpec,
  type OperatorMeasurementCollection,
  type OperatorMeasurementPoint,
  type OperatorNumericExpected,
  type OperatorOperatingParams,
  type OperatorSafetyFinding,
  type OperatorSafetyLimits,
  type OperatorSafetyReport,
  type OperatorTicket,
  type OperatorTicketActionKind,
  type OperatorTicketActor,
  type OperatorTicketActorKind,
  type OperatorTicketBody,
  type OperatorTicketLedger,
  type OperatorTicketPin,
  type OperatorTicketStatus,
  type OperatorTicketVerdict,
  type OperatorTicketVerdictStatus,
  type OperatorTraceEvent,
  type OperatorTraceEventKind,
} from '../doc/operatorTicketTypes';
import { digestOf, documentRevision, partDigests } from '../util/digest';
import { revisionOf } from '../util/revision';

export {
  OPERATOR_ATTACHMENT_KINDS,
  OPERATOR_TICKET_ACTION_KINDS,
  OPERATOR_TICKET_ACTOR_KINDS,
  OPERATOR_TICKET_COLLECTION_SCHEMA,
  OPERATOR_TICKET_LEDGER_SCHEMA,
  OPERATOR_TICKET_SCHEMA,
  OPERATOR_TICKET_STATUSES,
  OPERATOR_TICKET_VERDICT_STATUSES,
  type OperatorAttachment,
  type OperatorAttachmentKind,
  type OperatorBooleanExpected,
  type OperatorExecutionOutcome,
  type OperatorExpectedSpec,
  type OperatorMeasurementCollection,
  type OperatorMeasurementPoint,
  type OperatorNumericExpected,
  type OperatorOperatingParams,
  type OperatorSafetyFinding,
  type OperatorSafetyLimits,
  type OperatorSafetyReport,
  type OperatorTicket,
  type OperatorTicketActionKind,
  type OperatorTicketActor,
  type OperatorTicketActorKind,
  type OperatorTicketBody,
  type OperatorTicketLedger,
  type OperatorTicketPin,
  type OperatorTicketStatus,
  type OperatorTicketVerdict,
  type OperatorTicketVerdictStatus,
  type OperatorTraceEvent,
  type OperatorTraceEventKind,
};

export const OPERATOR_TICKET_ERROR_CODES = {
  INVALID_INPUT: 'TICKET_INVALID_INPUT',
  INVALID_ACTION_KIND: 'TICKET_INVALID_ACTION_KIND',
  INVALID_INSTRUCTION: 'TICKET_INVALID_INSTRUCTION',
  INVALID_TARGET_REF: 'TICKET_INVALID_TARGET_REF',
  NON_FINITE_VALUE: 'TICKET_NON_FINITE_VALUE',
  NEGATIVE_TOLERANCE: 'TICKET_NEGATIVE_TOLERANCE',
  INVALID_TOLERANCE_RANGE: 'TICKET_INVALID_TOLERANCE_RANGE',
  INVALID_DEADLINE: 'TICKET_INVALID_DEADLINE',
  SAFETY_LIMIT_EXCEEDED: 'TICKET_SAFETY_LIMIT_EXCEEDED',
  HAZARDOUS_INSTRUCTION: 'TICKET_HAZARDOUS_INSTRUCTION',
  INVALID_TRANSITION: 'TICKET_INVALID_TRANSITION',
  INVALID_MEASUREMENT: 'TICKET_INVALID_MEASUREMENT',
  UNIT_MISMATCH: 'TICKET_UNIT_MISMATCH',
  INVALID_ATTACHMENT: 'TICKET_INVALID_ATTACHMENT',
  PIN_MISMATCH: 'TICKET_PIN_MISMATCH',
  TICKET_NOT_FOUND: 'TICKET_NOT_FOUND',
  DUPLICATE_TICKET_ID: 'TICKET_DUPLICATE_TICKET_ID',
} as const;

export type OperatorTicketErrorCode =
  (typeof OPERATOR_TICKET_ERROR_CODES)[keyof typeof OPERATOR_TICKET_ERROR_CODES];

export class OperatorTicketError extends Error {
  readonly code: OperatorTicketErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly safetyReport?: OperatorSafetyReport;

  constructor(
    code: OperatorTicketErrorCode,
    message: string,
    options?: {
      details?: Readonly<Record<string, unknown>>;
      safetyReport?: OperatorSafetyReport;
    },
  ) {
    super(message);
    this.name = 'OperatorTicketError';
    this.code = code;
    if (options?.details) this.details = options.details;
    if (options?.safetyReport) this.safetyReport = options.safetyReport;
  }
}

export const DEFAULT_OPERATOR_SAFETY_LIMITS: OperatorSafetyLimits = Object.freeze({
  maxTemperatureC: 300,
  maxBedTemperatureC: 120,
  maxForceN: 500,
  maxTorqueNm: 50,
  maxProbeSpeedMmS: 50,
  maxVoltageV: 48,
  maxPressureBar: 10,
  maxDimensionMM: 2000,
  minDimensionMM: -2000,
  maxBuildEnvelopeMM: [500, 500, 500] as const,
  warningRatio: 0.85,
  tightToleranceWarningMM: 0.005,
  looseToleranceRatioWarning: 0.5,
});

export interface OperatorNumericExpectedInput {
  readonly kind?: 'numeric';
  readonly value: number;
  readonly unit?: string;
  readonly tolerance?: number;
  readonly lowerTolerance?: number;
  readonly upperTolerance?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface OperatorBooleanExpectedInput {
  readonly kind?: 'boolean';
  readonly value: boolean;
  readonly description?: string;
}

export type OperatorExpectedInput = OperatorNumericExpectedInput | OperatorBooleanExpectedInput;

export interface IssueOperatorTicketInput {
  readonly id?: string;
  readonly action: OperatorTicketActionKind;
  /** Optional StudioDoc to pin `designRevision`, `docRevisionFnv`, and `partDigest` automatically. */
  readonly doc?: StudioDoc;
  /** Explicit design revision identifier when `doc` is not provided. */
  readonly designRevision?: string;
  /** Target part ID (`'base'` or placed instance id). Defaults to `instanceId ?? 'base'`. */
  readonly partId?: string;
  /** Optional placed assembly instance ID. */
  readonly instanceId?: string;
  /** Measurement point / datum reference (string ID or structured point). */
  readonly measurementPoint: string | OperatorMeasurementPoint;
  readonly instruction: string;
  readonly expected: OperatorExpectedInput;
  readonly operatingParams?: OperatorOperatingParams;
  readonly safetyLimits?: Partial<OperatorSafetyLimits>;
  readonly issuedBy?: OperatorTicketActor;
  readonly issuedAt?: string;
  readonly dueAt?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface StartOperatorTicketInput {
  readonly startedBy?: OperatorTicketActor;
  readonly startedAt?: string;
  readonly note?: string;
}

export interface CollectOperatorTicketInput {
  readonly collectedBy: OperatorTicketActor;
  readonly collectedAt?: string;
  readonly executionOutcome?: OperatorExecutionOutcome;
  readonly measuredValue?: number | boolean;
  readonly measuredUnit?: string;
  readonly instrument?: string;
  readonly notes?: string;
  readonly attachments?: readonly OperatorAttachment[];
  /** Optional safety guard from human collection files: verify revision matches ticket pin. */
  readonly pinnedDesignRevision?: string;
  /** Optional safety guard from human collection files: verify pinDigest matches ticket pin. */
  readonly pinDigest?: string;
}

export interface OperatorCollectionSubmission {
  readonly schema: typeof OPERATOR_TICKET_COLLECTION_SCHEMA;
  readonly ticketId: string;
  readonly pinnedDesignRevision?: string;
  readonly pinDigest?: string;
  readonly collectedBy: OperatorTicketActor;
  readonly collectedAt?: string;
  readonly executionOutcome: OperatorExecutionOutcome;
  readonly measuredValue?: number | boolean;
  readonly measuredUnit?: string;
  readonly instrument?: string;
  readonly notes?: string;
  readonly attachments: readonly OperatorAttachment[];
}

export interface OperatorCollectionTemplate {
  readonly schema: typeof OPERATOR_TICKET_COLLECTION_SCHEMA;
  readonly ticketId: string;
  readonly action: OperatorTicketActionKind;
  readonly instruction: string;
  readonly pinnedDesignRevision: string;
  readonly pinnedPartId: string;
  readonly pinnedInstanceId?: string;
  readonly pinnedPointId: string;
  readonly pinDigest: string;
  readonly expected: OperatorExpectedSpec;
  readonly dueAt?: string;
  readonly executionOutcome: OperatorExecutionOutcome;
  readonly measuredValue: number | boolean | null;
  readonly measuredUnit?: string;
  readonly collectedBy: { readonly kind: 'human'; readonly id: string; readonly name: string };
  readonly instrument: string;
  readonly notes: string;
  readonly attachments: readonly OperatorAttachment[];
}

export interface OperatorTicketTimeliness {
  readonly status: OperatorTicketStatus;
  readonly effectiveStatus: OperatorTicketStatus;
  readonly dueAt: string | null;
  readonly evaluatedAt: string;
  readonly isOverdue: boolean;
  readonly overdueByMs: number | null;
  readonly remainingMs: number | null;
}

export type OperatorTicketVerdictReportStatus =
  | OperatorTicketVerdictStatus
  | 'uncollected'
  | 'overdue'
  | 'expired'
  | 'cancelled';

export interface OperatorTicketVerdictReport {
  readonly ticketId: string;
  readonly action: OperatorTicketActionKind;
  readonly status: OperatorTicketStatus;
  readonly effectiveStatus: OperatorTicketStatus;
  readonly verdictStatus: OperatorTicketVerdictReportStatus;
  readonly verdict: OperatorTicketVerdict | null;
  readonly nominal: number | boolean;
  readonly measured: number | boolean | null;
  readonly unit?: string;
  readonly delta: number | null;
  readonly absDelta: number | null;
  readonly relativeDelta: number | null;
  readonly allowableMin: number | null;
  readonly allowableMax: number | null;
  readonly exceedance: number | null;
  readonly withinTolerance: boolean | null;
  readonly pinnedDesignRevision: string;
  readonly pinnedPartId: string;
  readonly pinnedInstanceId?: string;
  readonly pinnedPointId: string;
  readonly pinDigest: string;
  readonly currentDesignRevision: string | null;
  readonly staleAgainstCurrentRevision: boolean;
  readonly partDigestChanged: boolean | null;
  readonly timeliness: OperatorTicketTimeliness;
  readonly integrityValid: boolean;
}

export interface OperatorTicketIntegrityResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly expectedDigest: string;
  readonly actualDigest: string;
  readonly traceEventCount: number;
}

export type OperatorTicketFailureStage =
  | 'none'
  | 'physical_action'
  | 'tolerance_verdict'
  | 'deadline_overdue'
  | 'expired'
  | 'cancelled';

export interface OperatorTicketTraceReconstruction {
  readonly ticketId: string;
  readonly action: OperatorTicketActionKind;
  readonly status: OperatorTicketStatus;
  readonly effectiveStatus: OperatorTicketStatus;
  readonly pin: OperatorTicketPin;
  readonly staleness: {
    readonly pinnedDesignRevision: string;
    readonly currentDesignRevision: string | null;
    readonly staleAgainstCurrentRevision: boolean;
    readonly partDigestChanged: boolean | null;
  };
  readonly stages: {
    readonly issued: {
      readonly at: string;
      readonly by: OperatorTicketActor;
      readonly safetyStatus: OperatorSafetyReport['status'];
      readonly warningCount: number;
      readonly dueAt: string | null;
    };
    readonly physicalAction: {
      readonly started: boolean;
      readonly startedAt: string | null;
      readonly startedBy: OperatorTicketActor | null;
      readonly outcome: OperatorExecutionOutcome | 'pending' | 'aborted';
      readonly note: string | null;
    };
    readonly measurement: {
      readonly collected: boolean;
      readonly collectedAt: string | null;
      readonly collectedBy: OperatorTicketActor | null;
      readonly measuredValue: number | boolean | null;
      readonly measuredUnit: string | null;
      readonly normalizedMeasuredValue: number | boolean | null;
      readonly instrument: string | null;
      readonly attachmentCount: number;
      readonly pinnedDesignRevision: string;
      readonly pinnedPointId: string;
    };
    readonly verdict: {
      readonly evaluated: boolean;
      readonly status: OperatorTicketVerdictReportStatus;
      readonly delta: number | null;
      readonly absDelta: number | null;
      readonly withinTolerance: boolean | null;
      readonly exceedance: number | null;
      readonly reason: string | null;
    };
    readonly terminal: {
      readonly overdueAt: string | null;
      readonly expiredAt: string | null;
      readonly cancelledAt: string | null;
      readonly reason: string | null;
    };
  };
  readonly failureStage: OperatorTicketFailureStage;
  readonly failureSummary: string | null;
  readonly events: readonly OperatorTraceEvent[];
  readonly integrity: OperatorTicketIntegrityResult;
  readonly traceDigest: string;
}

export interface OperatorTicketListFilter {
  readonly status?: OperatorTicketStatus;
  readonly effectiveStatus?: OperatorTicketStatus;
  readonly action?: OperatorTicketActionKind;
  readonly partId?: string;
  readonly instanceId?: string;
  readonly designRevision?: string;
  readonly verdictStatus?: OperatorTicketVerdictReportStatus;
  readonly overdueOnly?: boolean;
  readonly staleOnly?: boolean;
  readonly currentDoc?: StudioDoc;
  readonly currentDesignRevision?: string;
  readonly now?: string;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const FORBIDDEN_METADATA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HAZARDOUS_PATTERNS: readonly { readonly re: RegExp; readonly reason: string }[] = [
  {
    re: /\b(bypass|disable|override|defeat|remove|disconnect)\b.{0,36}\b(interlock|safety\s*guard|safety\s*switch|thermal\s*runaway|e-?stop|emergency\s*stop|limit\s*switch|enclosure\s*door)\b/i,
    reason: 'Instruction attempts to bypass or disable a physical safety interlock or guard.',
  },
  {
    re: /\b(touch|grab|hold|handle)\b.{0,28}\b(live\s*mains|live\s*voltage|energized\s*bus|hot\s*nozzle|heated\s*bed|moving\s*spindle|rotating\s*cutter)\b/i,
    reason: 'Instruction directs an operator to physically contact a live electrical, thermal, or rotating hazard.',
  },
];

interface UnitDefinition {
  readonly dimension: 'length' | 'angle' | 'mass' | 'force' | 'torque' | 'temperature' | 'pressure' | 'voltage' | 'time';
  readonly toBase: (v: number) => number;
  readonly fromBase: (v: number) => number;
}

const UNIT_DEFS: Readonly<Record<string, UnitDefinition>> = {
  mm: { dimension: 'length', toBase: v => v, fromBase: v => v },
  cm: { dimension: 'length', toBase: v => v * 10, fromBase: v => v / 10 },
  m: { dimension: 'length', toBase: v => v * 1000, fromBase: v => v / 1000 },
  um: { dimension: 'length', toBase: v => v * 1e-3, fromBase: v => v * 1e3 },
  'µm': { dimension: 'length', toBase: v => v * 1e-3, fromBase: v => v * 1e3 },
  in: { dimension: 'length', toBase: v => v * 25.4, fromBase: v => v / 25.4 },
  inch: { dimension: 'length', toBase: v => v * 25.4, fromBase: v => v / 25.4 },
  deg: { dimension: 'angle', toBase: v => v, fromBase: v => v },
  '°': { dimension: 'angle', toBase: v => v, fromBase: v => v },
  rad: { dimension: 'angle', toBase: v => (v * 180) / Math.PI, fromBase: v => (v * Math.PI) / 180 },
  g: { dimension: 'mass', toBase: v => v, fromBase: v => v },
  kg: { dimension: 'mass', toBase: v => v * 1000, fromBase: v => v / 1000 },
  mg: { dimension: 'mass', toBase: v => v * 1e-3, fromBase: v => v * 1e3 },
  n: { dimension: 'force', toBase: v => v, fromBase: v => v },
  kn: { dimension: 'force', toBase: v => v * 1000, fromBase: v => v / 1000 },
  nm: { dimension: 'torque', toBase: v => v, fromBase: v => v },
  'n·m': { dimension: 'torque', toBase: v => v, fromBase: v => v },
  c: { dimension: 'temperature', toBase: v => v, fromBase: v => v },
  '°c': { dimension: 'temperature', toBase: v => v, fromBase: v => v },
  k: { dimension: 'temperature', toBase: v => v - 273.15, fromBase: v => v + 273.15 },
  bar: { dimension: 'pressure', toBase: v => v, fromBase: v => v },
  kpa: { dimension: 'pressure', toBase: v => v / 100, fromBase: v => v * 100 },
  mpa: { dimension: 'pressure', toBase: v => v * 10, fromBase: v => v / 10 },
  v: { dimension: 'voltage', toBase: v => v, fromBase: v => v },
  mv: { dimension: 'voltage', toBase: v => v / 1000, fromBase: v => v * 1000 },
  s: { dimension: 'time', toBase: v => v, fromBase: v => v },
  ms: { dimension: 'time', toBase: v => v / 1000, fromBase: v => v * 1000 },
  min: { dimension: 'time', toBase: v => v * 60, fromBase: v => v / 60 },
};

function normalizeZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseIsoTimestamp(raw: unknown, label: string): { ok: true; iso: string; ms: number } | { ok: false; message: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, message: `${label} must be a non-empty ISO-8601 timestamp.` };
  }
  const trimmed = raw.trim();
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    return { ok: false, message: `${label} ("${trimmed}") is not a valid ISO-8601 timestamp.` };
  }
  return { ok: true, iso: new Date(ms).toISOString(), ms };
}

function normalizeUnitKey(unit: string): string {
  return unit.trim().toLowerCase();
}

function convertMeasurementUnit(
  value: number,
  fromUnit: string,
  toUnit: string,
): { ok: true; value: number } | { ok: false; reason: string } {
  const f = normalizeUnitKey(fromUnit);
  const t = normalizeUnitKey(toUnit);
  if (f === t) return { ok: true, value: normalizeZero(value) };
  const fDef = UNIT_DEFS[f];
  const tDef = UNIT_DEFS[t];
  if (!fDef || !tDef) {
    return { ok: false, reason: `Cannot convert unknown measurement unit "${fromUnit}" to expected unit "${toUnit}".` };
  }
  if (fDef.dimension !== tDef.dimension) {
    return {
      ok: false,
      reason: `Measurement unit "${fromUnit}" (${fDef.dimension}) is incompatible with expected unit "${toUnit}" (${tDef.dimension}).`,
    };
  }
  const converted = tDef.fromBase(fDef.toBase(value));
  if (!Number.isFinite(converted)) {
    return { ok: false, reason: `Unit conversion from "${fromUnit}" to "${toUnit}" produced a non-finite number.` };
  }
  return { ok: true, value: normalizeZero(converted) };
}

function resolveSafetyLimits(overrides?: Partial<OperatorSafetyLimits>): OperatorSafetyLimits {
  if (!overrides) return DEFAULT_OPERATOR_SAFETY_LIMITS;
  const merged: OperatorSafetyLimits = {
    maxTemperatureC: overrides.maxTemperatureC ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxTemperatureC,
    maxBedTemperatureC: overrides.maxBedTemperatureC ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxBedTemperatureC,
    maxForceN: overrides.maxForceN ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxForceN,
    maxTorqueNm: overrides.maxTorqueNm ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxTorqueNm,
    maxProbeSpeedMmS: overrides.maxProbeSpeedMmS ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxProbeSpeedMmS,
    maxVoltageV: overrides.maxVoltageV ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxVoltageV,
    maxPressureBar: overrides.maxPressureBar ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxPressureBar,
    maxDimensionMM: overrides.maxDimensionMM ?? DEFAULT_OPERATOR_SAFETY_LIMITS.maxDimensionMM,
    minDimensionMM: overrides.minDimensionMM ?? DEFAULT_OPERATOR_SAFETY_LIMITS.minDimensionMM,
    maxBuildEnvelopeMM: overrides.maxBuildEnvelopeMM
      ? [
          overrides.maxBuildEnvelopeMM[0],
          overrides.maxBuildEnvelopeMM[1],
          overrides.maxBuildEnvelopeMM[2],
        ]
      : DEFAULT_OPERATOR_SAFETY_LIMITS.maxBuildEnvelopeMM,
    warningRatio: overrides.warningRatio ?? DEFAULT_OPERATOR_SAFETY_LIMITS.warningRatio,
    tightToleranceWarningMM:
      overrides.tightToleranceWarningMM ?? DEFAULT_OPERATOR_SAFETY_LIMITS.tightToleranceWarningMM,
    looseToleranceRatioWarning:
      overrides.looseToleranceRatioWarning ?? DEFAULT_OPERATOR_SAFETY_LIMITS.looseToleranceRatioWarning,
  };
  const numericChecks: readonly [string, number][] = [
    ['maxTemperatureC', merged.maxTemperatureC],
    ['maxBedTemperatureC', merged.maxBedTemperatureC],
    ['maxForceN', merged.maxForceN],
    ['maxTorqueNm', merged.maxTorqueNm],
    ['maxProbeSpeedMmS', merged.maxProbeSpeedMmS],
    ['maxVoltageV', merged.maxVoltageV],
    ['maxPressureBar', merged.maxPressureBar],
    ['maxDimensionMM', merged.maxDimensionMM],
    ['minDimensionMM', merged.minDimensionMM],
    ['warningRatio', merged.warningRatio],
    ['tightToleranceWarningMM', merged.tightToleranceWarningMM],
    ['looseToleranceRatioWarning', merged.looseToleranceRatioWarning],
    ['maxBuildEnvelopeMM[0]', merged.maxBuildEnvelopeMM[0]],
    ['maxBuildEnvelopeMM[1]', merged.maxBuildEnvelopeMM[1]],
    ['maxBuildEnvelopeMM[2]', merged.maxBuildEnvelopeMM[2]],
  ];
  for (const [label, val] of numericChecks) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
        `Safety limit "${label}" must be a finite number.`,
        { details: { field: label, value: val } },
      );
    }
  }
  return merged;
}

function normalizeActor(actor: unknown, fallback?: OperatorTicketActor): OperatorTicketActor {
  if (actor === undefined && fallback) return fallback;
  if (!isPlainRecord(actor)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Actor must be an object with kind ("agent" | "human" | "system") and non-empty id.',
    );
  }
  const kind = actor.kind as OperatorTicketActorKind;
  if (!(OPERATOR_TICKET_ACTOR_KINDS as readonly string[]).includes(kind)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      `Actor kind must be one of ${OPERATOR_TICKET_ACTOR_KINDS.join(', ')}.`,
      { details: { kind } },
    );
  }
  if (typeof actor.id !== 'string' || actor.id.trim().length === 0) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Actor id must be a non-empty string.',
    );
  }
  return {
    kind,
    id: actor.id.trim(),
    ...(typeof actor.name === 'string' && actor.name.trim() ? { name: actor.name.trim() } : {}),
    ...(typeof actor.model === 'string' && actor.model.trim() ? { model: actor.model.trim() } : {}),
  };
}

function computePinDigest(pin: Omit<OperatorTicketPin, 'pinDigest'>): string {
  return digestOf({
    designRevision: pin.designRevision,
    ...(pin.docRevisionFnv !== undefined ? { docRevisionFnv: pin.docRevisionFnv } : {}),
    partId: pin.partId,
    ...(pin.instanceId !== undefined ? { instanceId: pin.instanceId } : {}),
    ...(pin.partDigest !== undefined ? { partDigest: pin.partDigest } : {}),
    measurementPoint: pin.measurementPoint,
  });
}

function computeTraceEventHash(event: Omit<OperatorTraceEvent, 'hash' | 'eventId'>): string {
  return digestOf({
    seq: event.seq,
    kind: event.kind,
    at: event.at,
    actor: event.actor,
    designRevision: event.designRevision,
    summary: event.summary,
    payload: event.payload,
    prevHash: event.prevHash,
  });
}

function createTraceEvent(params: {
  seq: number;
  kind: OperatorTraceEventKind;
  at: string;
  actor: OperatorTicketActor;
  designRevision: string;
  summary: string;
  payload: Readonly<Record<string, unknown>>;
  prevHash: string | null;
}): OperatorTraceEvent {
  const hash = computeTraceEventHash(params);
  return {
    ...params,
    eventId: `ev_${params.seq}_${hash.slice(0, 8)}`,
    hash,
  };
}

function stripTicketDigest(ticket: OperatorTicket): OperatorTicketBody {
  const { digest, ...body } = ticket;
  void digest;
  return body;
}

function finalizeTicket(body: OperatorTicketBody): OperatorTicket {
  return {
    ...body,
    digest: digestOf(body),
  };
}

function normalizeMeasurementPoint(
  raw: string | OperatorMeasurementPoint | undefined,
  findings: OperatorSafetyFinding[],
  limits: OperatorSafetyLimits,
): OperatorMeasurementPoint | null {
  if (typeof raw === 'string') {
    const id = raw.trim();
    if (!id) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
        severity: 'error',
        field: 'measurementPoint',
        message: 'measurementPoint must be a non-empty string or object with a non-empty id.',
      });
      return null;
    }
    return { id };
  }
  if (!isPlainRecord(raw) || typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
      severity: 'error',
      field: 'measurementPoint.id',
      message: 'measurementPoint.id must be a non-empty string.',
    });
    return null;
  }
  let coords: readonly [number, number, number] | undefined;
  if (raw.coordinatesMM !== undefined) {
    if (!Array.isArray(raw.coordinatesMM) || raw.coordinatesMM.length !== 3) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
        severity: 'error',
        field: 'measurementPoint.coordinatesMM',
        message: 'measurementPoint.coordinatesMM must be a 3-element tuple [x, y, z] in mm.',
      });
    } else {
      const [x, y, z] = raw.coordinatesMM;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        findings.push({
          code: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
          severity: 'error',
          field: 'measurementPoint.coordinatesMM',
          message: 'measurementPoint.coordinatesMM entries must all be finite numbers.',
          value: raw.coordinatesMM,
        });
      } else {
        for (const [axisName, coord] of [['x', x], ['y', y], ['z', z]] as const) {
          if (coord > limits.maxDimensionMM || coord < limits.minDimensionMM) {
            findings.push({
              code: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
              severity: 'error',
              field: `measurementPoint.coordinatesMM.${axisName}`,
              message: `Measurement coordinate ${axisName}=${coord} mm is outside operating range [${limits.minDimensionMM}, ${limits.maxDimensionMM}] mm.`,
              value: coord,
              limit: [limits.minDimensionMM, limits.maxDimensionMM],
            });
          }
        }
        coords = [normalizeZero(x), normalizeZero(y), normalizeZero(z)];
      }
    }
  }
  if (raw.axis !== undefined && raw.axis !== 'x' && raw.axis !== 'y' && raw.axis !== 'z') {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
      severity: 'error',
      field: 'measurementPoint.axis',
      message: 'measurementPoint.axis must be "x", "y", or "z".',
      value: raw.axis,
    });
  }
  return {
    id: raw.id.trim(),
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
    ...(typeof raw.datum === 'string' && raw.datum.trim() ? { datum: raw.datum.trim() } : {}),
    ...(typeof raw.face === 'string' && raw.face.trim() ? { face: raw.face.trim() } : {}),
    ...(typeof raw.edge === 'string' && raw.edge.trim() ? { edge: raw.edge.trim() } : {}),
    ...(typeof raw.featureId === 'string' && raw.featureId.trim() ? { featureId: raw.featureId.trim() } : {}),
    ...(raw.axis === 'x' || raw.axis === 'y' || raw.axis === 'z' ? { axis: raw.axis } : {}),
    ...(coords ? { coordinatesMM: coords } : {}),
  };
}

function normalizeExpectedSpec(
  raw: OperatorExpectedInput | undefined,
  findings: OperatorSafetyFinding[],
  limits: OperatorSafetyLimits,
): OperatorExpectedSpec | null {
  if (!isPlainRecord(raw)) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      severity: 'error',
      field: 'expected',
      message: 'expected must be an object specifying a numeric or boolean target value.',
    });
    return null;
  }

  const inferredKind =
    raw.kind === 'boolean' || (raw.kind === undefined && typeof raw.value === 'boolean')
      ? 'boolean'
      : 'numeric';

  if (inferredKind === 'boolean') {
    if (typeof raw.value !== 'boolean') {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
        severity: 'error',
        field: 'expected.value',
        message: 'Boolean expected spec requires a boolean value.',
        value: raw.value,
      });
      return null;
    }
    return {
      kind: 'boolean',
      value: raw.value,
      ...(typeof raw.description === 'string' && raw.description.trim()
        ? { description: raw.description.trim() }
        : {}),
    };
  }

  // Numeric expected spec
  const numRaw = raw as OperatorNumericExpectedInput;
  if (typeof numRaw.value !== 'number' || !Number.isFinite(numRaw.value)) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
      severity: 'error',
      field: 'expected.value',
      message: 'Numeric expected.value must be a finite number.',
      value: numRaw.value,
    });
    return null;
  }
  const value = normalizeZero(numRaw.value);
  const unit = typeof numRaw.unit === 'string' && numRaw.unit.trim().length > 0 ? numRaw.unit.trim() : 'mm';

  // Validate numeric tolerance / range fields
  const checkFiniteOpt = (field: string, val: unknown): boolean => {
    if (val === undefined) return true;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
        severity: 'error',
        field,
        message: `${field} must be a finite number.`,
        value: val,
      });
      return false;
    }
    return true;
  };

  const okTol = checkFiniteOpt('expected.tolerance', numRaw.tolerance);
  const okLow = checkFiniteOpt('expected.lowerTolerance', numRaw.lowerTolerance);
  const okHigh = checkFiniteOpt('expected.upperTolerance', numRaw.upperTolerance);
  const okMin = checkFiniteOpt('expected.min', numRaw.min);
  const okMax = checkFiniteOpt('expected.max', numRaw.max);
  if (!okTol || !okLow || !okHigh || !okMin || !okMax) return null;

  if (numRaw.tolerance !== undefined && numRaw.tolerance < 0) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.NEGATIVE_TOLERANCE,
      severity: 'error',
      field: 'expected.tolerance',
      message: `expected.tolerance must be >= 0 (got ${numRaw.tolerance}).`,
      value: numRaw.tolerance,
    });
    return null;
  }
  if (numRaw.lowerTolerance !== undefined && numRaw.lowerTolerance < 0) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.NEGATIVE_TOLERANCE,
      severity: 'error',
      field: 'expected.lowerTolerance',
      message: `expected.lowerTolerance must be >= 0 (got ${numRaw.lowerTolerance}).`,
      value: numRaw.lowerTolerance,
    });
    return null;
  }
  if (numRaw.upperTolerance !== undefined && numRaw.upperTolerance < 0) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.NEGATIVE_TOLERANCE,
      severity: 'error',
      field: 'expected.upperTolerance',
      message: `expected.upperTolerance must be >= 0 (got ${numRaw.upperTolerance}).`,
      value: numRaw.upperTolerance,
    });
    return null;
  }

  let allowableMin: number;
  let allowableMax: number;
  let lowerTolerance: number | undefined;
  let upperTolerance: number | undefined;
  let tolerance: number | undefined;

  const hasExplicitBounds = numRaw.min !== undefined || numRaw.max !== undefined;
  const hasAsymmetricTol = numRaw.lowerTolerance !== undefined || numRaw.upperTolerance !== undefined;
  const hasSymmetricTol = numRaw.tolerance !== undefined;

  if (hasExplicitBounds) {
    allowableMin = normalizeZero(numRaw.min ?? value);
    allowableMax = normalizeZero(numRaw.max ?? value);
  } else if (hasAsymmetricTol) {
    lowerTolerance = normalizeZero(numRaw.lowerTolerance ?? numRaw.tolerance ?? 0);
    upperTolerance = normalizeZero(numRaw.upperTolerance ?? numRaw.tolerance ?? 0);
    allowableMin = normalizeZero(value - lowerTolerance);
    allowableMax = normalizeZero(value + upperTolerance);
  } else if (hasSymmetricTol) {
    tolerance = normalizeZero(numRaw.tolerance!);
    allowableMin = normalizeZero(value - tolerance);
    allowableMax = normalizeZero(value + tolerance);
  } else {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TOLERANCE_RANGE,
      severity: 'error',
      field: 'expected.tolerance',
      message: 'Numeric expected spec must provide tolerance, lowerTolerance/upperTolerance, or min/max.',
    });
    return null;
  }

  if (allowableMin > allowableMax) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TOLERANCE_RANGE,
      severity: 'error',
      field: 'expected.min',
      message: `Allowable range is inverted: min (${allowableMin}) > max (${allowableMax}).`,
      value: { min: allowableMin, max: allowableMax },
    });
    return null;
  }

  const boundEps = 1e-12 * Math.max(1, Math.abs(value), Math.abs(allowableMin), Math.abs(allowableMax));
  if (value < allowableMin - boundEps || value > allowableMax + boundEps) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TOLERANCE_RANGE,
      severity: 'error',
      field: 'expected.value',
      message: `Nominal expected.value (${value}) lies outside allowable range [${allowableMin}, ${allowableMax}].`,
      value,
      limit: [allowableMin, allowableMax],
    });
    return null;
  }

  // Dimension range safety check when unit is a known length unit
  const unitDef = UNIT_DEFS[normalizeUnitKey(unit)];
  if (unitDef?.dimension === 'length') {
    const valMM = unitDef.toBase(value);
    const minMM = unitDef.toBase(allowableMin);
    const maxMM = unitDef.toBase(allowableMax);
    if (valMM > limits.maxDimensionMM || valMM < limits.minDimensionMM) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
        severity: 'error',
        field: 'expected.value',
        message: `Nominal length ${value} ${unit} (${valMM} mm) exceeds operating dimension bounds [${limits.minDimensionMM}, ${limits.maxDimensionMM}] mm.`,
        value: valMM,
        limit: [limits.minDimensionMM, limits.maxDimensionMM],
      });
    }
    const halfSpanMM = (maxMM - minMM) / 2;
    if (halfSpanMM === 0) {
      findings.push({
        code: 'ZERO_TOLERANCE_WARNING',
        severity: 'warning',
        field: 'expected.tolerance',
        message: 'Allowable tolerance band is 0; physical measurements rarely achieve exact zero deviation.',
        value: 0,
      });
    } else if (halfSpanMM < limits.tightToleranceWarningMM) {
      findings.push({
        code: 'TIGHT_TOLERANCE_WARNING',
        severity: 'warning',
        field: 'expected.tolerance',
        message: `Tolerance half-band (${halfSpanMM.toFixed(4)} mm) is tighter than manual workshop warning threshold (${limits.tightToleranceWarningMM} mm).`,
        value: halfSpanMM,
        limit: limits.tightToleranceWarningMM,
      });
    }
  } else if (allowableMax - allowableMin === 0) {
    findings.push({
      code: 'ZERO_TOLERANCE_WARNING',
      severity: 'warning',
      field: 'expected.tolerance',
      message: 'Allowable tolerance band is 0; physical measurements rarely achieve exact zero deviation.',
      value: 0,
    });
  }

  const halfSpan = (allowableMax - allowableMin) / 2;
  if (Math.abs(value) > 1e-12 && halfSpan / Math.abs(value) > limits.looseToleranceRatioWarning) {
    findings.push({
      code: 'LOOSE_TOLERANCE_WARNING',
      severity: 'warning',
      field: 'expected.tolerance',
      message: `Tolerance half-band (${halfSpan} ${unit}) exceeds ${(limits.looseToleranceRatioWarning * 100).toFixed(0)}% of nominal value (${value} ${unit}).`,
      value: halfSpan / Math.abs(value),
      limit: limits.looseToleranceRatioWarning,
    });
  }

  return {
    kind: 'numeric',
    value,
    unit,
    ...(tolerance !== undefined ? { tolerance } : {}),
    ...(lowerTolerance !== undefined ? { lowerTolerance } : {}),
    ...(upperTolerance !== undefined ? { upperTolerance } : {}),
    allowableMin,
    allowableMax,
  };
}

function validateOperatingParams(
  params: OperatorOperatingParams | undefined,
  findings: OperatorSafetyFinding[],
  limits: OperatorSafetyLimits,
): OperatorOperatingParams | undefined {
  if (params === undefined) return undefined;
  if (!isPlainRecord(params)) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      severity: 'error',
      field: 'operatingParams',
      message: 'operatingParams must be a plain object when provided.',
    });
    return undefined;
  }

  const checkRange = (
    field: string,
    val: unknown,
    min: number,
    max: number,
    unit: string,
    strictPositive = false,
  ): number | undefined => {
    if (val === undefined) return undefined;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
        severity: 'error',
        field: `operatingParams.${field}`,
        message: `operatingParams.${field} must be a finite number.`,
        value: val,
      });
      return undefined;
    }
    if (strictPositive ? val <= min : val < min) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
        severity: 'error',
        field: `operatingParams.${field}`,
        message: `operatingParams.${field} (${val} ${unit}) is below safe minimum (${min} ${unit}).`,
        value: val,
        limit: min,
      });
      return undefined;
    }
    if (val > max) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
        severity: 'error',
        field: `operatingParams.${field}`,
        message: `operatingParams.${field} (${val} ${unit}) exceeds safe operating limit (${max} ${unit}).`,
        value: val,
        limit: max,
      });
      return undefined;
    }
    if (val >= max * limits.warningRatio) {
      findings.push({
        code: 'NEAR_SAFETY_LIMIT_WARNING',
        severity: 'warning',
        field: `operatingParams.${field}`,
        message: `operatingParams.${field} (${val} ${unit}) is within ${Math.round((1 - limits.warningRatio) * 100)}% of hard limit (${max} ${unit}).`,
        value: val,
        limit: max,
      });
    }
    return normalizeZero(val);
  };

  const temperatureC = checkRange('temperatureC', params.temperatureC, -50, limits.maxTemperatureC, '°C');
  const bedTemperatureC = checkRange('bedTemperatureC', params.bedTemperatureC, 0, limits.maxBedTemperatureC, '°C');
  const forceN = checkRange('forceN', params.forceN, 0, limits.maxForceN, 'N');
  const torqueNm = checkRange('torqueNm', params.torqueNm, 0, limits.maxTorqueNm, 'N·m');
  const probeSpeedMmS = checkRange('probeSpeedMmS', params.probeSpeedMmS, 0, limits.maxProbeSpeedMmS, 'mm/s', true);
  const voltageV = checkRange('voltageV', params.voltageV, 0, limits.maxVoltageV, 'V');
  const pressureBar = checkRange('pressureBar', params.pressureBar, 0, limits.maxPressureBar, 'bar');

  let buildEnvelopeMM: readonly [number, number, number] | undefined;
  if (params.buildEnvelopeMM !== undefined) {
    if (!Array.isArray(params.buildEnvelopeMM) || params.buildEnvelopeMM.length !== 3) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
        severity: 'error',
        field: 'operatingParams.buildEnvelopeMM',
        message: 'operatingParams.buildEnvelopeMM must be a 3-element tuple [x, y, z] in mm.',
      });
    } else {
      const axes = ['x', 'y', 'z'] as const;
      let ok = true;
      const out: [number, number, number] = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        const v = params.buildEnvelopeMM[i];
        const max = limits.maxBuildEnvelopeMM[i];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          findings.push({
            code: OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
            severity: 'error',
            field: `operatingParams.buildEnvelopeMM.${axes[i]}`,
            message: `buildEnvelopeMM.${axes[i]} must be a finite number.`,
            value: v,
          });
          ok = false;
        } else if (v <= 0 || v > max) {
          findings.push({
            code: OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED,
            severity: 'error',
            field: `operatingParams.buildEnvelopeMM.${axes[i]}`,
            message: `buildEnvelopeMM.${axes[i]} (${v} mm) is outside safe build volume (0, ${max}] mm.`,
            value: v,
            limit: max,
          });
          ok = false;
        } else {
          if (v >= max * limits.warningRatio) {
            findings.push({
              code: 'NEAR_BUILD_ENVELOPE_WARNING',
              severity: 'warning',
              field: `operatingParams.buildEnvelopeMM.${axes[i]}`,
              message: `buildEnvelopeMM.${axes[i]} (${v} mm) approaches build envelope limit (${max} mm).`,
              value: v,
              limit: max,
            });
          }
          out[i] = normalizeZero(v);
        }
      }
      if (ok) buildEnvelopeMM = out;
    }
  }

  return {
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(bedTemperatureC !== undefined ? { bedTemperatureC } : {}),
    ...(forceN !== undefined ? { forceN } : {}),
    ...(torqueNm !== undefined ? { torqueNm } : {}),
    ...(probeSpeedMmS !== undefined ? { probeSpeedMmS } : {}),
    ...(voltageV !== undefined ? { voltageV } : {}),
    ...(pressureBar !== undefined ? { pressureBar } : {}),
    ...(buildEnvelopeMM !== undefined ? { buildEnvelopeMM } : {}),
  };
}

function validateAndPrepareIssuance(input: IssueOperatorTicketInput): {
  readonly report: OperatorSafetyReport;
  readonly issuedAt: string;
  readonly dueAt?: string;
  readonly pin?: OperatorTicketPin;
  readonly expected?: OperatorExpectedSpec;
  readonly operatingParams?: OperatorOperatingParams;
  readonly instruction: string;
} {
  const limits = resolveSafetyLimits(input?.safetyLimits);
  const findings: OperatorSafetyFinding[] = [];
  const issuedTs = input?.issuedAt !== undefined
    ? parseIsoTimestamp(input.issuedAt, 'issuedAt')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };

  let issuedAt = new Date().toISOString();
  let issuedMs = Date.now();
  if (!issuedTs.ok) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE,
      severity: 'error',
      field: 'issuedAt',
      message: issuedTs.message,
      value: input?.issuedAt,
    });
  } else {
    issuedAt = issuedTs.iso;
    issuedMs = issuedTs.ms;
  }

  if (!isPlainRecord(input)) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      severity: 'error',
      field: 'input',
      message: 'Operator ticket issuance input must be a plain object.',
    });
    return {
      report: { status: 'refused', checkedAt: issuedAt, findings, limits },
      issuedAt,
      instruction: '',
    };
  }

  // 1. Action kind
  if (!(OPERATOR_TICKET_ACTION_KINDS as readonly string[]).includes(input.action)) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_ACTION_KIND,
      severity: 'error',
      field: 'action',
      message: `Invalid action kind "${String(input.action)}". Expected one of: ${OPERATOR_TICKET_ACTION_KINDS.join(', ')}.`,
      value: input.action,
    });
  }

  // 2. Instruction text + hazard screening
  const instruction = typeof input.instruction === 'string' ? input.instruction.trim() : '';
  if (!instruction) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_INSTRUCTION,
      severity: 'error',
      field: 'instruction',
      message: 'instruction must be a non-empty string describing the physical action.',
    });
  } else {
    for (const hazard of HAZARDOUS_PATTERNS) {
      if (hazard.re.test(instruction)) {
        findings.push({
          code: OPERATOR_TICKET_ERROR_CODES.HAZARDOUS_INSTRUCTION,
          severity: 'error',
          field: 'instruction',
          message: hazard.reason,
        });
      }
    }
  }

  // 3. Target pinning (designRevision, partId, instanceId, measurementPoint)
  const doc = input.doc;
  const designRevision = doc
    ? documentRevision(doc)
    : typeof input.designRevision === 'string' && input.designRevision.trim().length > 0
      ? input.designRevision.trim()
      : '';
  if (!designRevision) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
      severity: 'error',
      field: 'designRevision',
      message: 'designRevision (or a valid StudioDoc) is required to pin the ticket to a design revision.',
    });
  }

  const instanceId =
    typeof input.instanceId === 'string' && input.instanceId.trim().length > 0
      ? input.instanceId.trim()
      : undefined;
  const rawPartId =
    typeof input.partId === 'string' && input.partId.trim().length > 0
      ? input.partId.trim()
      : instanceId ?? (doc ? 'base' : '');

  if (!rawPartId) {
    findings.push({
      code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
      severity: 'error',
      field: 'partId',
      message: 'partId or instanceId must be a non-empty string.',
    });
  }

  let partDigestVal: string | undefined;
  if (doc) {
    const instances = doc.instances ?? [];
    if (instanceId && !instances.some(inst => inst.id === instanceId)) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
        severity: 'error',
        field: 'instanceId',
        message: `Target instanceId "${instanceId}" does not exist in the provided document.`,
        value: instanceId,
      });
    }
    if (
      rawPartId &&
      rawPartId !== 'base' &&
      !instances.some(inst => inst.id === rawPartId) &&
      !(rawPartId in (doc.outputs ?? {})) &&
      !doc.nodes.some(node => node.id === rawPartId)
    ) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_TARGET_REF,
        severity: 'error',
        field: 'partId',
        message: `Target partId "${rawPartId}" does not match "base", any instance id, output key, or node id in the provided document.`,
        value: rawPartId,
      });
    }
    const digests = partDigests(doc);
    partDigestVal = digests[instanceId ?? rawPartId] ?? digests.base;
  }

  const point = normalizeMeasurementPoint(input.measurementPoint, findings, limits);

  // 4. Expected value + tolerance validation
  const expected = normalizeExpectedSpec(input.expected, findings, limits);

  // 5. Operating parameter safety limits
  const operatingParams = validateOperatingParams(input.operatingParams, findings, limits);

  // 6. Deadline validation
  let dueAt: string | undefined;
  if (input.dueAt !== undefined) {
    const parsedDue = parseIsoTimestamp(input.dueAt, 'dueAt');
    if (!parsedDue.ok) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE,
        severity: 'error',
        field: 'dueAt',
        message: parsedDue.message,
        value: input.dueAt,
      });
    } else if (parsedDue.ms < issuedMs) {
      findings.push({
        code: OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE,
        severity: 'error',
        field: 'dueAt',
        message: `dueAt (${parsedDue.iso}) cannot precede issuedAt (${issuedAt}).`,
        value: parsedDue.iso,
        limit: issuedAt,
      });
    } else {
      dueAt = parsedDue.iso;
      if (parsedDue.ms - issuedMs < 5 * 60 * 1000) {
        findings.push({
          code: 'SHORT_DEADLINE_WARNING',
          severity: 'warning',
          field: 'dueAt',
          message: 'Deadline is less than 5 minutes after issuance.',
          value: parsedDue.iso,
        });
      }
    }
  } else {
    findings.push({
      code: 'MISSING_DEADLINE',
      severity: 'warning',
      field: 'dueAt',
      message: 'No dueAt deadline specified; overdue tracking will remain inactive.',
    });
  }

  const hasError = findings.some(f => f.severity === 'error');
  const hasWarning = findings.some(f => f.severity === 'warning');
  const report: OperatorSafetyReport = {
    status: hasError ? 'refused' : hasWarning ? 'warn' : 'pass',
    checkedAt: issuedAt,
    findings,
    limits,
  };

  let pin: OperatorTicketPin | undefined;
  if (!hasError && point && designRevision && rawPartId) {
    const pinBase: Omit<OperatorTicketPin, 'pinDigest'> = {
      designRevision,
      ...(doc ? { docRevisionFnv: revisionOf(doc) } : {}),
      partId: rawPartId,
      ...(instanceId ? { instanceId } : {}),
      ...(partDigestVal ? { partDigest: partDigestVal } : {}),
      measurementPoint: point,
    };
    pin = {
      ...pinBase,
      pinDigest: computePinDigest(pinBase),
    };
  }

  return {
    report,
    issuedAt,
    ...(dueAt ? { dueAt } : {}),
    ...(pin ? { pin } : {}),
    ...(expected ? { expected } : {}),
    ...(operatingParams && Object.keys(operatingParams).length > 0 ? { operatingParams } : {}),
    instruction,
  };
}

/**
 * Evaluate operator ticket safety and input validity without mutating or throwing on safety refusals.
 */
export function validateOperatorTicketSafety(input: IssueOperatorTicketInput): OperatorSafetyReport {
  return validateAndPrepareIssuance(input).report;
}

/**
 * Issue a new operator ticket pinned immutably to the issuance design revision and measurement point.
 * Refuses with `OperatorTicketError` when any safety limit, non-finite value, negative tolerance,
 * or invalid target reference is detected.
 */
export function issueOperatorTicket(input: IssueOperatorTicketInput): OperatorTicket {
  const prepared = validateAndPrepareIssuance(input);
  if (prepared.report.status === 'refused' || !prepared.pin || !prepared.expected) {
    const firstError = prepared.report.findings.find(f => f.severity === 'error');
    const code = (firstError?.code ?? OPERATOR_TICKET_ERROR_CODES.SAFETY_LIMIT_EXCEEDED) as OperatorTicketErrorCode;
    throw new OperatorTicketError(
      code,
      firstError?.message ?? 'Operator ticket refused by safety validation gate.',
      {
        details: { findings: prepared.report.findings },
        safetyReport: prepared.report,
      },
    );
  }

  const issuedBy = normalizeActor(input.issuedBy, { kind: 'agent', id: 'cad-agent' });
  const id =
    typeof input.id === 'string' && input.id.trim().length > 0
      ? input.id.trim()
      : `ot_${digestOf({
          action: input.action,
          pinDigest: prepared.pin.pinDigest,
          instruction: prepared.instruction,
          expected: prepared.expected,
          issuedAt: prepared.issuedAt,
          issuedBy,
        }).slice(0, 16)}`;

  let metadata: Readonly<Record<string, string | number | boolean>> | undefined;
  if (input.metadata !== undefined) {
    if (!isPlainRecord(input.metadata)) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
        'metadata must be a plain record of string, number, or boolean values.',
      );
    }
    const clean: Record<string, string | number | boolean> = {};
    for (const k of Object.getOwnPropertyNames(input.metadata)) {
      if (FORBIDDEN_METADATA_KEYS.has(k)) {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
          `metadata key "${k}" is forbidden.`,
          { details: { key: k } },
        );
      }
      const v = input.metadata[k];
      if (typeof v === 'number' && !Number.isFinite(v)) {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
          `metadata.${k} must be finite.`,
        );
      }
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
          `metadata.${k} must be a string, finite number, or boolean.`,
        );
      }
      clean[k] = typeof v === 'number' ? normalizeZero(v) : v;
    }
    if (Object.keys(clean).length > 0) metadata = clean;
  }

  const issuedEvent = createTraceEvent({
    seq: 1,
    kind: 'ticket_issued',
    at: prepared.issuedAt,
    actor: issuedBy,
    designRevision: prepared.pin.designRevision,
    summary: `Issued ${input.action} ticket ${id} on ${prepared.pin.partId}@${prepared.pin.measurementPoint.id} (safety=${prepared.report.status}).`,
    payload: {
      action: input.action,
      pinDigest: prepared.pin.pinDigest,
      partId: prepared.pin.partId,
      ...(prepared.pin.instanceId ? { instanceId: prepared.pin.instanceId } : {}),
      measurementPointId: prepared.pin.measurementPoint.id,
      expected: prepared.expected,
      safetyStatus: prepared.report.status,
      warningCount: prepared.report.findings.filter(f => f.severity === 'warning').length,
      ...(prepared.dueAt ? { dueAt: prepared.dueAt } : {}),
    },
    prevHash: null,
  });

  const body: OperatorTicketBody = {
    schema: OPERATOR_TICKET_SCHEMA,
    id,
    action: input.action,
    status: 'issued',
    issuedAt: prepared.issuedAt,
    issuedBy,
    ...(prepared.dueAt ? { dueAt: prepared.dueAt } : {}),
    pin: prepared.pin,
    instruction: prepared.instruction,
    expected: prepared.expected,
    ...(prepared.operatingParams ? { operatingParams: prepared.operatingParams } : {}),
    safetyCheck: prepared.report,
    ...(metadata ? { metadata } : {}),
    trace: [issuedEvent],
  };

  return finalizeTicket(body);
}

/**
 * Optional lifecycle transition: mark an issued ticket as `in_progress` when an operator starts work.
 */
export function startOperatorTicket(
  ticket: OperatorTicket,
  input: StartOperatorTicketInput = {},
): OperatorTicket {
  if (ticket.status !== 'issued') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Cannot start ticket ${ticket.id} from status "${ticket.status}" (expected "issued").`,
      { details: { ticketId: ticket.id, status: ticket.status } },
    );
  }
  const startedAtRes = input.startedAt !== undefined
    ? parseIsoTimestamp(input.startedAt, 'startedAt')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!startedAtRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, startedAtRes.message);
  }
  const startedBy = normalizeActor(input.startedBy, { kind: 'human', id: 'operator' });
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : undefined;
  const prev = ticket.trace[ticket.trace.length - 1];
  const event = createTraceEvent({
    seq: ticket.trace.length + 1,
    kind: 'action_started',
    at: startedAtRes.iso,
    actor: startedBy,
    designRevision: ticket.pin.designRevision,
    summary: `Operator ${startedBy.id} started ${ticket.action} action for ticket ${ticket.id}.`,
    payload: {
      ...(note ? { note } : {}),
    },
    prevHash: prev?.hash ?? null,
  });

  const body: OperatorTicketBody = {
    ...stripTicketDigest(ticket),
    status: 'in_progress',
    startedAt: startedAtRes.iso,
    startedBy,
    ...(note ? { startNote: note } : {}),
    trace: [...ticket.trace, event],
  };
  return finalizeTicket(body);
}

function normalizeAttachments(raw: readonly OperatorAttachment[] | undefined): readonly OperatorAttachment[] {
  if (!raw || raw.length === 0) return [];
  if (!Array.isArray(raw)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
      'attachments must be an array.',
    );
  }
  return raw.map((item, idx) => {
    if (!isPlainRecord(item)) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
        `attachments[${idx}] must be an object.`,
      );
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
        `attachments[${idx}].name must be a non-empty string.`,
      );
    }
    const kind = item.kind as OperatorAttachmentKind;
    if (!(OPERATOR_ATTACHMENT_KINDS as readonly string[]).includes(kind)) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
        `attachments[${idx}].kind must be one of ${OPERATOR_ATTACHMENT_KINDS.join(', ')}.`,
      );
    }
    let sha256: string | undefined;
    if (item.sha256 !== undefined) {
      if (typeof item.sha256 !== 'string' || !SHA256_HEX_RE.test(item.sha256)) {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
          `attachments[${idx}].sha256 must be a 64-char lowercase hex SHA-256 digest.`,
        );
      }
      sha256 = item.sha256;
    }
    let sizeBytes: number | undefined;
    if (item.sizeBytes !== undefined) {
      if (
        typeof item.sizeBytes !== 'number' ||
        !Number.isFinite(item.sizeBytes) ||
        !Number.isInteger(item.sizeBytes) ||
        item.sizeBytes < 0
      ) {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.INVALID_ATTACHMENT,
          `attachments[${idx}].sizeBytes must be a non-negative integer.`,
        );
      }
      sizeBytes = item.sizeBytes;
    }
    return {
      name,
      kind,
      ...(typeof item.path === 'string' && item.path.trim() ? { path: item.path.trim() } : {}),
      ...(typeof item.mimeType === 'string' && item.mimeType.trim() ? { mimeType: item.mimeType.trim() } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
    };
  });
}

function computeDeterministicVerdict(
  ticket: OperatorTicket,
  collection: OperatorMeasurementCollection,
  evaluatedAt: string,
): OperatorTicketVerdict {
  const { expected, pin } = ticket;

  if (collection.executionOutcome === 'failed') {
    if (expected.kind === 'numeric') {
      const measured =
        typeof collection.normalizedMeasuredValue === 'number'
          ? normalizeZero(collection.normalizedMeasuredValue)
          : null;
      const delta = measured !== null ? normalizeZero(measured - expected.value) : null;
      const absDelta = delta !== null ? Math.abs(delta) : null;
      const relativeDelta =
        delta !== null && Math.abs(expected.value) > 1e-12 ? delta / Math.abs(expected.value) : null;
      return {
        status: 'fail',
        evaluatedAt,
        nominal: expected.value,
        measured,
        unit: expected.unit,
        delta,
        absDelta,
        relativeDelta,
        allowableMin: expected.allowableMin,
        allowableMax: expected.allowableMax,
        exceedance:
          measured === null
            ? null
            : measured < expected.allowableMin
              ? normalizeZero(expected.allowableMin - measured)
              : measured > expected.allowableMax
                ? normalizeZero(measured - expected.allowableMax)
                : 0,
        withinTolerance: false,
        reason: collection.notes
          ? `Physical ${ticket.action} execution failed: ${collection.notes}`
          : `Physical ${ticket.action} execution reported failure.`,
        pinnedDesignRevision: pin.designRevision,
        pinnedPointId: pin.measurementPoint.id,
        pinDigest: pin.pinDigest,
      };
    }
    return {
      status: 'fail',
      evaluatedAt,
      nominal: expected.value,
      measured: typeof collection.normalizedMeasuredValue === 'boolean' ? collection.normalizedMeasuredValue : null,
      delta: null,
      absDelta: null,
      relativeDelta: null,
      allowableMin: null,
      allowableMax: null,
      exceedance: null,
      withinTolerance: false,
      reason: collection.notes
        ? `Physical ${ticket.action} execution failed: ${collection.notes}`
        : `Physical ${ticket.action} execution reported failure.`,
      pinnedDesignRevision: pin.designRevision,
      pinnedPointId: pin.measurementPoint.id,
      pinDigest: pin.pinDigest,
    };
  }

  if (expected.kind === 'boolean') {
    const measured = collection.normalizedMeasuredValue as boolean;
    const passed = measured === expected.value;
    return {
      status: passed ? 'pass' : 'fail',
      evaluatedAt,
      nominal: expected.value,
      measured,
      delta: null,
      absDelta: null,
      relativeDelta: null,
      allowableMin: null,
      allowableMax: null,
      exceedance: null,
      withinTolerance: passed,
      reason: passed
        ? `Measured boolean outcome (${String(measured)}) matched expected (${String(expected.value)}).`
        : `Measured boolean outcome (${String(measured)}) did not match expected (${String(expected.value)}).`,
      pinnedDesignRevision: pin.designRevision,
      pinnedPointId: pin.measurementPoint.id,
      pinDigest: pin.pinDigest,
    };
  }

  const measured = normalizeZero(collection.normalizedMeasuredValue as number);
  const delta = normalizeZero(measured - expected.value);
  const absDelta = Math.abs(delta);
  const relativeDelta = Math.abs(expected.value) > 1e-12 ? delta / Math.abs(expected.value) : null;
  const eps = 1e-12 * Math.max(1, Math.abs(expected.value), Math.abs(measured), Math.abs(expected.allowableMin), Math.abs(expected.allowableMax));
  const withinTolerance = measured >= expected.allowableMin - eps && measured <= expected.allowableMax + eps;
  const exceedance = withinTolerance
    ? 0
    : measured < expected.allowableMin
      ? normalizeZero(expected.allowableMin - measured)
      : normalizeZero(measured - expected.allowableMax);

  const status: OperatorTicketVerdictStatus = withinTolerance ? 'pass' : 'out_of_tolerance';
  const reason = withinTolerance
    ? `Measured ${measured} ${expected.unit} is within allowable range [${expected.allowableMin}, ${expected.allowableMax}] ${expected.unit} (delta ${delta >= 0 ? '+' : ''}${delta} ${expected.unit}).`
    : `Measured ${measured} ${expected.unit} is outside allowable range [${expected.allowableMin}, ${expected.allowableMax}] ${expected.unit} by ${exceedance} ${expected.unit} (delta ${delta >= 0 ? '+' : ''}${delta} ${expected.unit}).`;

  return {
    status,
    evaluatedAt,
    nominal: expected.value,
    measured,
    unit: expected.unit,
    delta,
    absDelta,
    relativeDelta,
    allowableMin: expected.allowableMin,
    allowableMax: expected.allowableMax,
    exceedance,
    withinTolerance,
    reason,
    pinnedDesignRevision: pin.designRevision,
    pinnedPointId: pin.measurementPoint.id,
    pinDigest: pin.pinDigest,
  };
}

/**
 * Collect a human operator's physical action & measurement result into a ticket,
 * immutably bound to the issuance design revision and measurement point, and compute
 * its deterministic verdict (`pass` | `fail` | `out_of_tolerance`).
 */
export function collectOperatorTicketResult(
  ticket: OperatorTicket,
  input: CollectOperatorTicketInput,
): OperatorTicket {
  if (ticket.status === 'collected' || ticket.status === 'expired' || ticket.status === 'cancelled') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Cannot collect measurement for ticket ${ticket.id} in terminal status "${ticket.status}".`,
      { details: { ticketId: ticket.id, status: ticket.status } },
    );
  }
  if (!isPlainRecord(input)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Collection input must be an object.',
    );
  }

  // Verify optional pin assertions from human submission forms
  if (
    input.pinnedDesignRevision !== undefined &&
    (typeof input.pinnedDesignRevision !== 'string' ||
      input.pinnedDesignRevision.trim() !== ticket.pin.designRevision)
  ) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
      `Collection pinnedDesignRevision ("${String(input.pinnedDesignRevision)}") does not match ticket pin ("${ticket.pin.designRevision}").`,
      {
        details: {
          expected: ticket.pin.designRevision,
          actual: input.pinnedDesignRevision,
        },
      },
    );
  }
  if (
    input.pinDigest !== undefined &&
    (typeof input.pinDigest !== 'string' || input.pinDigest.trim() !== ticket.pin.pinDigest)
  ) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
      `Collection pinDigest ("${String(input.pinDigest)}") does not match ticket pinDigest ("${ticket.pin.pinDigest}").`,
      {
        details: {
          expected: ticket.pin.pinDigest,
          actual: input.pinDigest,
        },
      },
    );
  }

  const collectedBy = normalizeActor(input.collectedBy);
  const collectedAtRes = input.collectedAt !== undefined
    ? parseIsoTimestamp(input.collectedAt, 'collectedAt')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!collectedAtRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, collectedAtRes.message);
  }

  const executionOutcome: OperatorExecutionOutcome = input.executionOutcome ?? 'completed';
  if (executionOutcome !== 'completed' && executionOutcome !== 'failed') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_MEASUREMENT,
      `executionOutcome must be "completed" or "failed" (got "${String(executionOutcome)}").`,
    );
  }

  const attachments = normalizeAttachments(input.attachments);
  const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : undefined;
  const instrument = typeof input.instrument === 'string' && input.instrument.trim() ? input.instrument.trim() : undefined;

  let measuredValue: number | boolean | undefined;
  let measuredUnit: string | undefined;
  let normalizedMeasuredValue: number | boolean | undefined;

  if (ticket.expected.kind === 'numeric') {
    if (executionOutcome === 'completed' || input.measuredValue !== undefined) {
      if (typeof input.measuredValue !== 'number' || !Number.isFinite(input.measuredValue)) {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.NON_FINITE_VALUE,
          'Numeric ticket collection requires a finite numeric measuredValue.',
          { details: { measuredValue: input.measuredValue } },
        );
      }
      measuredValue = normalizeZero(input.measuredValue);
      measuredUnit =
        typeof input.measuredUnit === 'string' && input.measuredUnit.trim().length > 0
          ? input.measuredUnit.trim()
          : ticket.expected.unit;
      const converted = convertMeasurementUnit(measuredValue, measuredUnit, ticket.expected.unit);
      if (!converted.ok) {
        throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.UNIT_MISMATCH, converted.reason, {
          details: { measuredUnit, expectedUnit: ticket.expected.unit },
        });
      }
      normalizedMeasuredValue = converted.value;
    }
  } else {
    if (executionOutcome === 'completed' || input.measuredValue !== undefined) {
      if (typeof input.measuredValue !== 'boolean') {
        throw new OperatorTicketError(
          OPERATOR_TICKET_ERROR_CODES.INVALID_MEASUREMENT,
          'Boolean ticket collection requires a boolean measuredValue.',
          { details: { measuredValue: input.measuredValue } },
        );
      }
      measuredValue = input.measuredValue;
      normalizedMeasuredValue = input.measuredValue;
    }
  }

  const collection: OperatorMeasurementCollection = {
    collectedAt: collectedAtRes.iso,
    collectedBy,
    pinnedDesignRevision: ticket.pin.designRevision,
    pinnedPartId: ticket.pin.partId,
    ...(ticket.pin.instanceId ? { pinnedInstanceId: ticket.pin.instanceId } : {}),
    pinnedPointId: ticket.pin.measurementPoint.id,
    pinDigest: ticket.pin.pinDigest,
    executionOutcome,
    ...(measuredValue !== undefined ? { measuredValue } : {}),
    ...(measuredUnit !== undefined ? { measuredUnit } : {}),
    ...(normalizedMeasuredValue !== undefined ? { normalizedMeasuredValue } : {}),
    ...(instrument ? { instrument } : {}),
    ...(notes ? { notes } : {}),
    attachments,
  };

  const verdict = computeDeterministicVerdict(ticket, collection, collectedAtRes.iso);

  const prev1 = ticket.trace[ticket.trace.length - 1];
  const collectedEvent = createTraceEvent({
    seq: ticket.trace.length + 1,
    kind: 'measurement_collected',
    at: collectedAtRes.iso,
    actor: collectedBy,
    designRevision: ticket.pin.designRevision,
    summary: `Collected ${ticket.action} result (${executionOutcome}) for ${ticket.id} pinned to ${ticket.pin.designRevision.slice(0, 12)}.`,
    payload: {
      executionOutcome,
      ...(measuredValue !== undefined ? { measuredValue } : {}),
      ...(measuredUnit !== undefined ? { measuredUnit } : {}),
      ...(normalizedMeasuredValue !== undefined ? { normalizedMeasuredValue } : {}),
      ...(instrument ? { instrument } : {}),
      ...(notes ? { notes } : {}),
      attachmentCount: attachments.length,
      pinnedDesignRevision: ticket.pin.designRevision,
      pinnedPointId: ticket.pin.measurementPoint.id,
      pinDigest: ticket.pin.pinDigest,
    },
    prevHash: prev1?.hash ?? null,
  });

  const verdictEvent = createTraceEvent({
    seq: ticket.trace.length + 2,
    kind: 'verdict_recorded',
    at: collectedAtRes.iso,
    actor: { kind: 'system', id: 'operator-ticket-evaluator' },
    designRevision: ticket.pin.designRevision,
    summary: `Verdict for ${ticket.id}: ${verdict.status} (${verdict.reason})`,
    payload: {
      status: verdict.status,
      nominal: verdict.nominal,
      measured: verdict.measured,
      delta: verdict.delta,
      absDelta: verdict.absDelta,
      withinTolerance: verdict.withinTolerance,
      exceedance: verdict.exceedance,
      pinDigest: verdict.pinDigest,
    },
    prevHash: collectedEvent.hash,
  });

  const body: OperatorTicketBody = {
    ...stripTicketDigest(ticket),
    status: 'collected',
    collection,
    verdict,
    trace: [...ticket.trace, collectedEvent, verdictEvent],
  };

  return finalizeTicket(body);
}

/**
 * Explicitly transition an uncollected ticket past `dueAt` to `overdue` without silent coercion.
 */
export function markOperatorTicketOverdue(
  ticket: OperatorTicket,
  input: { readonly at?: string; readonly reason?: string; readonly actor?: OperatorTicketActor } = {},
): OperatorTicket {
  if (ticket.status !== 'issued' && ticket.status !== 'in_progress') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Cannot mark ticket ${ticket.id} overdue from status "${ticket.status}".`,
      { details: { ticketId: ticket.id, status: ticket.status } },
    );
  }
  if (!ticket.dueAt) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE,
      `Ticket ${ticket.id} has no dueAt deadline and cannot be marked overdue.`,
    );
  }
  const atRes = input.at !== undefined
    ? parseIsoTimestamp(input.at, 'at')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!atRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, atRes.message);
  }
  const dueMs = Date.parse(ticket.dueAt);
  if (atRes.ms <= dueMs) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Ticket ${ticket.id} is not overdue yet (at=${atRes.iso} <= dueAt=${ticket.dueAt}).`,
      { details: { at: atRes.iso, dueAt: ticket.dueAt } },
    );
  }

  const actor = normalizeActor(input.actor, { kind: 'system', id: 'operator-ticket-clock' });
  const overdueByMs = atRes.ms - dueMs;
  const reason =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim()
      : `Ticket exceeded deadline ${ticket.dueAt} by ${overdueByMs} ms.`;
  const prev = ticket.trace[ticket.trace.length - 1];
  const event = createTraceEvent({
    seq: ticket.trace.length + 1,
    kind: 'marked_overdue',
    at: atRes.iso,
    actor,
    designRevision: ticket.pin.designRevision,
    summary: `Ticket ${ticket.id} marked overdue (${reason}).`,
    payload: { dueAt: ticket.dueAt, overdueByMs, reason },
    prevHash: prev?.hash ?? null,
  });

  const body: OperatorTicketBody = {
    ...stripTicketDigest(ticket),
    status: 'overdue',
    overdueAt: atRes.iso,
    trace: [...ticket.trace, event],
  };
  return finalizeTicket(body);
}

/**
 * Explicitly expire an uncollected ticket (`issued` | `in_progress` | `overdue`).
 */
export function expireOperatorTicket(
  ticket: OperatorTicket,
  input: { readonly at?: string; readonly reason?: string; readonly actor?: OperatorTicketActor } = {},
): OperatorTicket {
  if (ticket.status === 'collected' || ticket.status === 'expired' || ticket.status === 'cancelled') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Cannot expire ticket ${ticket.id} in terminal status "${ticket.status}".`,
      { details: { ticketId: ticket.id, status: ticket.status } },
    );
  }
  const atRes = input.at !== undefined
    ? parseIsoTimestamp(input.at, 'at')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!atRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, atRes.message);
  }
  const actor = normalizeActor(input.actor, { kind: 'system', id: 'operator-ticket-clock' });
  const reason =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim()
      : 'Ticket expired without physical measurement collection.';
  const prev = ticket.trace[ticket.trace.length - 1];
  const event = createTraceEvent({
    seq: ticket.trace.length + 1,
    kind: 'ticket_expired',
    at: atRes.iso,
    actor,
    designRevision: ticket.pin.designRevision,
    summary: `Ticket ${ticket.id} expired: ${reason}`,
    payload: { reason, previousStatus: ticket.status },
    prevHash: prev?.hash ?? null,
  });

  const body: OperatorTicketBody = {
    ...stripTicketDigest(ticket),
    status: 'expired',
    expiredAt: atRes.iso,
    terminationReason: reason,
    trace: [...ticket.trace, event],
  };
  return finalizeTicket(body);
}

/**
 * Explicitly cancel an uncollected ticket (`issued` | `in_progress` | `overdue`).
 */
export function cancelOperatorTicket(
  ticket: OperatorTicket,
  input: { readonly by: OperatorTicketActor; readonly reason: string; readonly at?: string },
): OperatorTicket {
  if (ticket.status === 'collected' || ticket.status === 'expired' || ticket.status === 'cancelled') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
      `Cannot cancel ticket ${ticket.id} in terminal status "${ticket.status}".`,
      { details: { ticketId: ticket.id, status: ticket.status } },
    );
  }
  const by = normalizeActor(input.by);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Cancellation requires a non-empty reason.',
    );
  }
  const atRes = input.at !== undefined
    ? parseIsoTimestamp(input.at, 'at')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!atRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, atRes.message);
  }
  const prev = ticket.trace[ticket.trace.length - 1];
  const event = createTraceEvent({
    seq: ticket.trace.length + 1,
    kind: 'ticket_cancelled',
    at: atRes.iso,
    actor: by,
    designRevision: ticket.pin.designRevision,
    summary: `Ticket ${ticket.id} cancelled by ${by.id}: ${reason}`,
    payload: { reason, previousStatus: ticket.status },
    prevHash: prev?.hash ?? null,
  });

  const body: OperatorTicketBody = {
    ...stripTicketDigest(ticket),
    status: 'cancelled',
    cancelledAt: atRes.iso,
    cancelledBy: by,
    terminationReason: reason,
    trace: [...ticket.trace, event],
  };
  return finalizeTicket(body);
}

/**
 * Evaluate deadline timeliness for a ticket without mutating or silently coercing its state.
 */
export function evaluateTicketTimeliness(
  ticket: OperatorTicket,
  now?: string,
): OperatorTicketTimeliness {
  const nowRes = now !== undefined
    ? parseIsoTimestamp(now, 'now')
    : { ok: true as const, iso: new Date().toISOString(), ms: Date.now() };
  if (!nowRes.ok) {
    throw new OperatorTicketError(OPERATOR_TICKET_ERROR_CODES.INVALID_DEADLINE, nowRes.message);
  }
  const dueAt = ticket.dueAt ?? null;
  if (!dueAt) {
    return {
      status: ticket.status,
      effectiveStatus: ticket.status,
      dueAt: null,
      evaluatedAt: nowRes.iso,
      isOverdue: ticket.status === 'overdue',
      overdueByMs: null,
      remainingMs: null,
    };
  }
  const dueMs = Date.parse(dueAt);
  const diffMs = nowRes.ms - dueMs;
  const openForDeadline = ticket.status === 'issued' || ticket.status === 'in_progress' || ticket.status === 'overdue';
  const isOverdue = ticket.status === 'overdue' || (openForDeadline && diffMs > 0);
  const effectiveStatus: OperatorTicketStatus =
    (ticket.status === 'issued' || ticket.status === 'in_progress') && diffMs > 0
      ? 'overdue'
      : ticket.status;

  return {
    status: ticket.status,
    effectiveStatus,
    dueAt,
    evaluatedAt: nowRes.iso,
    isOverdue,
    overdueByMs: isOverdue && diffMs > 0 ? diffMs : null,
    remainingMs: openForDeadline && diffMs <= 0 ? -diffMs : null,
  };
}

/**
 * Verify cryptographic integrity of the ticket pin, trace hash chain, and overall ticket digest.
 */
export function verifyOperatorTicketIntegrity(ticket: OperatorTicket): OperatorTicketIntegrityResult {
  const errors: string[] = [];
  if (ticket.schema !== OPERATOR_TICKET_SCHEMA) {
    errors.push(`schema mismatch: expected ${OPERATOR_TICKET_SCHEMA}, got ${String(ticket.schema)}`);
  }
  const { pin } = ticket;
  const expectedPinDigest = computePinDigest({
    designRevision: pin.designRevision,
    ...(pin.docRevisionFnv !== undefined ? { docRevisionFnv: pin.docRevisionFnv } : {}),
    partId: pin.partId,
    ...(pin.instanceId !== undefined ? { instanceId: pin.instanceId } : {}),
    ...(pin.partDigest !== undefined ? { partDigest: pin.partDigest } : {}),
    measurementPoint: pin.measurementPoint,
  });
  if (pin.pinDigest !== expectedPinDigest) {
    errors.push(`pinDigest mismatch: expected ${expectedPinDigest}, got ${pin.pinDigest}`);
  }

  if (ticket.collection) {
    if (ticket.collection.pinnedDesignRevision !== pin.designRevision) {
      errors.push('collection.pinnedDesignRevision does not match ticket.pin.designRevision');
    }
    if (ticket.collection.pinnedPointId !== pin.measurementPoint.id) {
      errors.push('collection.pinnedPointId does not match ticket.pin.measurementPoint.id');
    }
    if (ticket.collection.pinDigest !== pin.pinDigest) {
      errors.push('collection.pinDigest does not match ticket.pin.pinDigest');
    }
  }

  if (ticket.verdict) {
    if (ticket.verdict.pinnedDesignRevision !== pin.designRevision) {
      errors.push('verdict.pinnedDesignRevision does not match ticket.pin.designRevision');
    }
    if (ticket.verdict.pinDigest !== pin.pinDigest) {
      errors.push('verdict.pinDigest does not match ticket.pin.pinDigest');
    }
  }

  const trace = Array.isArray(ticket.trace) ? ticket.trace : [];
  if (trace.length === 0) {
    errors.push('trace must contain at least one event starting with "ticket_issued"');
  } else if (trace[0]?.kind !== 'ticket_issued') {
    errors.push(`trace[0].kind expected "ticket_issued", got "${String(trace[0]?.kind)}"`);
  }

  let prevHash: string | null = null;
  for (let i = 0; i < trace.length; i++) {
    const ev = trace[i];
    if (ev.seq !== i + 1) {
      errors.push(`trace[${i}].seq expected ${i + 1}, got ${ev.seq}`);
    }
    if (ev.prevHash !== prevHash) {
      errors.push(`trace[${i}].prevHash broken chain link`);
    }
    const expectedHash = computeTraceEventHash({
      seq: ev.seq,
      kind: ev.kind,
      at: ev.at,
      actor: ev.actor,
      designRevision: ev.designRevision,
      summary: ev.summary,
      payload: ev.payload,
      prevHash: ev.prevHash,
    });
    if (ev.hash !== expectedHash) {
      errors.push(`trace[${i}].hash mismatch`);
    }
    prevHash = ev.hash;
  }

  const expectedDigest = digestOf(stripTicketDigest(ticket));
  const actualDigest = typeof ticket.digest === 'string' ? ticket.digest : '';
  if (expectedDigest !== actualDigest) {
    errors.push(`ticket.digest mismatch: expected ${expectedDigest}, got ${actualDigest}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    expectedDigest,
    actualDigest,
    traceEventCount: trace.length,
  };
}

function computeStaleness(
  ticket: OperatorTicket,
  options?: { readonly currentDoc?: StudioDoc; readonly currentDesignRevision?: string },
): {
  readonly currentDesignRevision: string | null;
  readonly staleAgainstCurrentRevision: boolean;
  readonly partDigestChanged: boolean | null;
} {
  const currentDesignRevision = options?.currentDoc
    ? documentRevision(options.currentDoc)
    : options?.currentDesignRevision?.trim() || null;

  const staleAgainstCurrentRevision =
    currentDesignRevision !== null ? currentDesignRevision !== ticket.pin.designRevision : false;

  let partDigestChanged: boolean | null = null;
  if (options?.currentDoc && ticket.pin.partDigest) {
    const digests = partDigests(options.currentDoc);
    const currentPartDigest = digests[ticket.pin.instanceId ?? ticket.pin.partId] ?? digests.base;
    partDigestChanged = currentPartDigest !== ticket.pin.partDigest;
  }

  return {
    currentDesignRevision,
    staleAgainstCurrentRevision,
    partDigestChanged,
  };
}

/**
 * Evaluate the current verdict & staleness report for a ticket without silent coercion.
 */
export function evaluateOperatorTicketVerdict(
  ticket: OperatorTicket,
  options?: { readonly currentDoc?: StudioDoc; readonly currentDesignRevision?: string; readonly now?: string },
): OperatorTicketVerdictReport {
  const timeliness = evaluateTicketTimeliness(ticket, options?.now);
  const staleness = computeStaleness(ticket, options);
  const integrity = verifyOperatorTicketIntegrity(ticket);

  let verdictStatus: OperatorTicketVerdictReportStatus;
  if (ticket.verdict) {
    verdictStatus = ticket.verdict.status;
  } else if (timeliness.effectiveStatus === 'overdue') {
    verdictStatus = 'overdue';
  } else if (ticket.status === 'expired') {
    verdictStatus = 'expired';
  } else if (ticket.status === 'cancelled') {
    verdictStatus = 'cancelled';
  } else {
    verdictStatus = 'uncollected';
  }

  const nominal = ticket.expected.value;
  const unit = ticket.expected.kind === 'numeric' ? ticket.expected.unit : undefined;

  return {
    ticketId: ticket.id,
    action: ticket.action,
    status: ticket.status,
    effectiveStatus: timeliness.effectiveStatus,
    verdictStatus,
    verdict: ticket.verdict ?? null,
    nominal,
    measured: ticket.verdict ? ticket.verdict.measured : null,
    ...(unit !== undefined ? { unit } : {}),
    delta: ticket.verdict ? ticket.verdict.delta : null,
    absDelta: ticket.verdict ? ticket.verdict.absDelta : null,
    relativeDelta: ticket.verdict ? ticket.verdict.relativeDelta : null,
    allowableMin: ticket.expected.kind === 'numeric' ? ticket.expected.allowableMin : null,
    allowableMax: ticket.expected.kind === 'numeric' ? ticket.expected.allowableMax : null,
    exceedance: ticket.verdict ? ticket.verdict.exceedance : null,
    withinTolerance: ticket.verdict ? ticket.verdict.withinTolerance : null,
    pinnedDesignRevision: ticket.pin.designRevision,
    pinnedPartId: ticket.pin.partId,
    ...(ticket.pin.instanceId ? { pinnedInstanceId: ticket.pin.instanceId } : {}),
    pinnedPointId: ticket.pin.measurementPoint.id,
    pinDigest: ticket.pin.pinDigest,
    currentDesignRevision: staleness.currentDesignRevision,
    staleAgainstCurrentRevision: staleness.staleAgainstCurrentRevision,
    partDigestChanged: staleness.partDigestChanged,
    timeliness,
    integrityValid: integrity.valid,
  };
}

/**
 * Deterministically reconstruct the unified trace linking
 * ticket -> physical action -> measurement -> verdict so any failure stage is unambiguously identifiable.
 */
export function reconstructOperatorTicketTrace(
  ticket: OperatorTicket,
  options?: { readonly currentDoc?: StudioDoc; readonly currentDesignRevision?: string; readonly now?: string },
): OperatorTicketTraceReconstruction {
  const verdictReport = evaluateOperatorTicketVerdict(ticket, options);
  const integrity = verifyOperatorTicketIntegrity(ticket);

  let failureStage: OperatorTicketFailureStage = 'none';
  let failureSummary: string | null = null;

  if (ticket.status === 'cancelled') {
    failureStage = 'cancelled';
    failureSummary = ticket.terminationReason ?? 'Ticket was cancelled before measurement collection.';
  } else if (ticket.status === 'expired') {
    failureStage = 'expired';
    failureSummary = ticket.terminationReason ?? 'Ticket expired without measurement collection.';
  } else if (ticket.collection?.executionOutcome === 'failed') {
    failureStage = 'physical_action';
    failureSummary = ticket.verdict?.reason ?? 'Physical execution failed during operator action.';
  } else if (ticket.verdict && (ticket.verdict.status === 'out_of_tolerance' || ticket.verdict.status === 'fail')) {
    failureStage = 'tolerance_verdict';
    failureSummary = ticket.verdict.reason;
  } else if (verdictReport.effectiveStatus === 'overdue') {
    failureStage = 'deadline_overdue';
    failureSummary = `Ticket is overdue (dueAt=${ticket.dueAt ?? 'unknown'}).`;
  }

  const physicalOutcome: OperatorExecutionOutcome | 'pending' | 'aborted' =
    ticket.collection
      ? ticket.collection.executionOutcome
      : ticket.status === 'cancelled' || ticket.status === 'expired'
        ? 'aborted'
        : 'pending';

  const core = {
    ticketId: ticket.id,
    action: ticket.action,
    status: ticket.status,
    effectiveStatus: verdictReport.effectiveStatus,
    pin: ticket.pin,
    staleness: {
      pinnedDesignRevision: ticket.pin.designRevision,
      currentDesignRevision: verdictReport.currentDesignRevision,
      staleAgainstCurrentRevision: verdictReport.staleAgainstCurrentRevision,
      partDigestChanged: verdictReport.partDigestChanged,
    },
    stages: {
      issued: {
        at: ticket.issuedAt,
        by: ticket.issuedBy,
        safetyStatus: ticket.safetyCheck.status,
        warningCount: ticket.safetyCheck.findings.filter(f => f.severity === 'warning').length,
        dueAt: ticket.dueAt ?? null,
      },
      physicalAction: {
        started: Boolean(ticket.startedAt || ticket.collection),
        startedAt: ticket.startedAt ?? null,
        startedBy: ticket.startedBy ?? null,
        outcome: physicalOutcome,
        note: ticket.startNote ?? null,
      },
      measurement: {
        collected: Boolean(ticket.collection),
        collectedAt: ticket.collection?.collectedAt ?? null,
        collectedBy: ticket.collection?.collectedBy ?? null,
        measuredValue: ticket.collection?.measuredValue ?? null,
        measuredUnit: ticket.collection?.measuredUnit ?? null,
        normalizedMeasuredValue: ticket.collection?.normalizedMeasuredValue ?? null,
        instrument: ticket.collection?.instrument ?? null,
        attachmentCount: ticket.collection?.attachments.length ?? 0,
        pinnedDesignRevision: ticket.pin.designRevision,
        pinnedPointId: ticket.pin.measurementPoint.id,
      },
      verdict: {
        evaluated: Boolean(ticket.verdict),
        status: verdictReport.verdictStatus,
        delta: verdictReport.delta,
        absDelta: verdictReport.absDelta,
        withinTolerance: verdictReport.withinTolerance,
        exceedance: verdictReport.exceedance,
        reason: ticket.verdict?.reason ?? null,
      },
      terminal: {
        overdueAt: ticket.overdueAt ?? null,
        expiredAt: ticket.expiredAt ?? null,
        cancelledAt: ticket.cancelledAt ?? null,
        reason: ticket.terminationReason ?? null,
      },
    },
    failureStage,
    failureSummary,
    events: ticket.trace,
    integrity,
  };

  return {
    ...core,
    traceDigest: digestOf(core),
  };
}

/**
 * Generate a ready-to-fill JSON collection template file for a human operator.
 */
export function createOperatorCollectionTemplate(ticket: OperatorTicket): OperatorCollectionTemplate {
  return {
    schema: OPERATOR_TICKET_COLLECTION_SCHEMA,
    ticketId: ticket.id,
    action: ticket.action,
    instruction: ticket.instruction,
    pinnedDesignRevision: ticket.pin.designRevision,
    pinnedPartId: ticket.pin.partId,
    ...(ticket.pin.instanceId ? { pinnedInstanceId: ticket.pin.instanceId } : {}),
    pinnedPointId: ticket.pin.measurementPoint.id,
    pinDigest: ticket.pin.pinDigest,
    expected: ticket.expected,
    ...(ticket.dueAt ? { dueAt: ticket.dueAt } : {}),
    executionOutcome: 'completed',
    measuredValue: null,
    ...(ticket.expected.kind === 'numeric' ? { measuredUnit: ticket.expected.unit } : {}),
    collectedBy: { kind: 'human', id: 'operator-1', name: '' },
    instrument: '',
    notes: '',
    attachments: [],
  };
}

/**
 * Parse and validate a human operator's JSON collection file submission.
 */
export function parseOperatorCollectionSubmission(raw: unknown): OperatorCollectionSubmission {
  if (!isPlainRecord(raw)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Operator collection submission must be a JSON object.',
    );
  }
  if (raw.schema !== undefined && raw.schema !== OPERATOR_TICKET_COLLECTION_SCHEMA) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      `Unsupported collection submission schema "${String(raw.schema)}" (expected "${OPERATOR_TICKET_COLLECTION_SCHEMA}").`,
    );
  }
  const ticketId = typeof raw.ticketId === 'string' ? raw.ticketId.trim() : '';
  if (!ticketId) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_INPUT,
      'Collection submission requires a non-empty ticketId.',
    );
  }
  const collectedBy = normalizeActor(raw.collectedBy, { kind: 'human', id: 'operator' });
  const executionOutcome: OperatorExecutionOutcome =
    raw.executionOutcome === undefined ? 'completed' : (raw.executionOutcome as OperatorExecutionOutcome);
  if (executionOutcome !== 'completed' && executionOutcome !== 'failed') {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.INVALID_MEASUREMENT,
      `executionOutcome must be "completed" or "failed" (got "${String(executionOutcome)}").`,
    );
  }
  const attachments = normalizeAttachments(raw.attachments as readonly OperatorAttachment[] | undefined);
  const measuredValue =
    raw.measuredValue === null || raw.measuredValue === undefined
      ? undefined
      : (raw.measuredValue as number | boolean);

  let pinnedDesignRevision: string | undefined;
  if ('pinnedDesignRevision' in raw && raw.pinnedDesignRevision !== undefined) {
    if (typeof raw.pinnedDesignRevision !== 'string' || raw.pinnedDesignRevision.trim().length === 0) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
        'Collection pinnedDesignRevision must be a non-empty string when provided.',
        { details: { pinnedDesignRevision: raw.pinnedDesignRevision } },
      );
    }
    pinnedDesignRevision = raw.pinnedDesignRevision.trim();
  }

  let pinDigest: string | undefined;
  if ('pinDigest' in raw && raw.pinDigest !== undefined) {
    if (typeof raw.pinDigest !== 'string' || raw.pinDigest.trim().length === 0) {
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.PIN_MISMATCH,
        'Collection pinDigest must be a non-empty string when provided.',
        { details: { pinDigest: raw.pinDigest } },
      );
    }
    pinDigest = raw.pinDigest.trim();
  }

  return {
    schema: OPERATOR_TICKET_COLLECTION_SCHEMA,
    ticketId,
    ...(pinnedDesignRevision !== undefined ? { pinnedDesignRevision } : {}),
    ...(pinDigest !== undefined ? { pinDigest } : {}),
    collectedBy,
    ...(typeof raw.collectedAt === 'string' && raw.collectedAt.trim() ? { collectedAt: raw.collectedAt.trim() } : {}),
    executionOutcome,
    ...(measuredValue !== undefined ? { measuredValue } : {}),
    ...(typeof raw.measuredUnit === 'string' && raw.measuredUnit.trim() ? { measuredUnit: raw.measuredUnit.trim() } : {}),
    ...(typeof raw.instrument === 'string' && raw.instrument.trim() ? { instrument: raw.instrument.trim() } : {}),
    ...(typeof raw.notes === 'string' && raw.notes.trim() ? { notes: raw.notes.trim() } : {}),
    attachments,
  };
}

/**
 * Append a newly issued ticket to a `StudioDoc`, refusing duplicate ticket IDs.
 */
export function appendOperatorTicketToDoc(doc: StudioDoc, ticket: OperatorTicket): StudioDoc {
  const existing = doc.operatorTickets ?? [];
  if (existing.some(t => t.id === ticket.id)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.DUPLICATE_TICKET_ID,
      `Operator ticket "${ticket.id}" already exists in document.`,
      { details: { ticketId: ticket.id } },
    );
  }
  return {
    ...doc,
    operatorTickets: [...existing, ticket],
  };
}

/**
 * Upsert an updated ticket (by ID) into a `StudioDoc` immutably.
 */
export function upsertOperatorTicketInDoc(doc: StudioDoc, ticket: OperatorTicket): StudioDoc {
  const existing = doc.operatorTickets ?? [];
  const idx = existing.findIndex(t => t.id === ticket.id);
  const next = idx >= 0
    ? [...existing.slice(0, idx), ticket, ...existing.slice(idx + 1)]
    : [...existing, ticket];
  return {
    ...doc,
    operatorTickets: next,
  };
}

/**
 * Find an operator ticket by ID in a `StudioDoc` or ticket list.
 */
export function findOperatorTicket(
  source: StudioDoc | readonly OperatorTicket[],
  ticketId: string,
): OperatorTicket | undefined {
  const list = Array.isArray(source) ? source : (source as StudioDoc).operatorTickets ?? [];
  return list.find(t => t.id === ticketId);
}

/**
 * Filter operator tickets by status, action, target part, staleness, overdue state, or verdict.
 */
export function listOperatorTickets(
  source: StudioDoc | readonly OperatorTicket[],
  filter: OperatorTicketListFilter = {},
): readonly OperatorTicket[] {
  const list: readonly OperatorTicket[] = Array.isArray(source) ? source : (source as StudioDoc).operatorTickets ?? [];
  return list.filter(ticket => {
    if (filter.status && ticket.status !== filter.status) return false;
    if (filter.action && ticket.action !== filter.action) return false;
    if (filter.partId && ticket.pin.partId !== filter.partId) return false;
    if (filter.instanceId && ticket.pin.instanceId !== filter.instanceId) return false;
    if (filter.designRevision && ticket.pin.designRevision !== filter.designRevision) return false;
    if (
      filter.effectiveStatus ||
      filter.verdictStatus ||
      filter.overdueOnly ||
      filter.staleOnly
    ) {
      const report = evaluateOperatorTicketVerdict(ticket, {
        ...(filter.currentDoc ? { currentDoc: filter.currentDoc } : {}),
        ...(filter.currentDesignRevision ? { currentDesignRevision: filter.currentDesignRevision } : {}),
        ...(filter.now ? { now: filter.now } : {}),
      });
      if (filter.effectiveStatus && report.effectiveStatus !== filter.effectiveStatus) return false;
      if (filter.verdictStatus && report.verdictStatus !== filter.verdictStatus) return false;
      if (filter.overdueOnly && !report.timeliness.isOverdue) return false;
      if (filter.staleOnly && !report.staleAgainstCurrentRevision) return false;
    }
    return true;
  });
}

/**
 * Create a standalone serializable ticket ledger container.
 */
export function createOperatorTicketLedger(
  tickets: readonly OperatorTicket[] = [],
  updatedAt = new Date().toISOString(),
): OperatorTicketLedger {
  return {
    schema: OPERATOR_TICKET_LEDGER_SCHEMA,
    updatedAt,
    tickets: [...tickets],
  };
}
