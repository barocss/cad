// Pure document-level schema types for Operator Tickets (#4926):
// Agent-issued physical human actions (print / measure / assemble / probe),
// safety gate reports, revision-pinned measurements, deterministic verdicts,
// and hash-chained lifecycle traces.

export const OPERATOR_TICKET_SCHEMA = 'barocss.operator-ticket/v1' as const;
export const OPERATOR_TICKET_COLLECTION_SCHEMA = 'barocss.operator-ticket-collection/v1' as const;
export const OPERATOR_TICKET_LEDGER_SCHEMA = 'barocss.operator-ticket-ledger/v1' as const;

export const OPERATOR_TICKET_ACTION_KINDS = ['print', 'measure', 'assemble', 'probe'] as const;
export type OperatorTicketActionKind = (typeof OPERATOR_TICKET_ACTION_KINDS)[number];

export const OPERATOR_TICKET_STATUSES = [
  'issued',
  'in_progress',
  'collected',
  'overdue',
  'expired',
  'cancelled',
] as const;
export type OperatorTicketStatus = (typeof OPERATOR_TICKET_STATUSES)[number];

export const OPERATOR_TICKET_VERDICT_STATUSES = ['pass', 'fail', 'out_of_tolerance'] as const;
export type OperatorTicketVerdictStatus = (typeof OPERATOR_TICKET_VERDICT_STATUSES)[number];

export const OPERATOR_TICKET_ACTOR_KINDS = ['agent', 'human', 'system'] as const;
export type OperatorTicketActorKind = (typeof OPERATOR_TICKET_ACTOR_KINDS)[number];

export const OPERATOR_ATTACHMENT_KINDS = ['photo', 'file', 'log', 'report'] as const;
export type OperatorAttachmentKind = (typeof OPERATOR_ATTACHMENT_KINDS)[number];

export type OperatorExecutionOutcome = 'completed' | 'failed';

export interface OperatorTicketActor {
  readonly kind: OperatorTicketActorKind;
  readonly id: string;
  readonly name?: string;
  readonly model?: string;
}

export interface OperatorMeasurementPoint {
  readonly id: string;
  readonly label?: string;
  readonly datum?: string;
  readonly face?: string;
  readonly edge?: string;
  readonly featureId?: string;
  readonly axis?: 'x' | 'y' | 'z';
  readonly coordinatesMM?: readonly [number, number, number];
}

export interface OperatorTicketPin {
  /** SHA-256 content revision of the design at issuance (e.g. `documentRevision(doc)`). */
  readonly designRevision: string;
  /** Optional 16-hex FNV-1a staleness revision (`revisionOf(doc)`) when issued from a StudioDoc. */
  readonly docRevisionFnv?: string;
  /** Target part identifier (`'base'` or placed instance id). */
  readonly partId: string;
  /** Optional placed assembly instance identifier. */
  readonly instanceId?: string;
  /** Optional SHA-256 digest of the pinned part (`partDigests(doc)[partId]`). */
  readonly partDigest?: string;
  /** Immutable datum/feature measurement location reference. */
  readonly measurementPoint: OperatorMeasurementPoint;
  /** Deterministic SHA-256 digest of the canonical pin fields. */
  readonly pinDigest: string;
}

export interface OperatorNumericExpected {
  readonly kind: 'numeric';
  readonly value: number;
  readonly unit: string;
  readonly tolerance?: number;
  readonly lowerTolerance?: number;
  readonly upperTolerance?: number;
  readonly allowableMin: number;
  readonly allowableMax: number;
}

export interface OperatorBooleanExpected {
  readonly kind: 'boolean';
  readonly value: boolean;
  readonly description?: string;
}

export type OperatorExpectedSpec = OperatorNumericExpected | OperatorBooleanExpected;

export interface OperatorOperatingParams {
  readonly temperatureC?: number;
  readonly bedTemperatureC?: number;
  readonly forceN?: number;
  readonly torqueNm?: number;
  readonly probeSpeedMmS?: number;
  readonly voltageV?: number;
  readonly pressureBar?: number;
  readonly buildEnvelopeMM?: readonly [number, number, number];
}

export interface OperatorSafetyLimits {
  readonly maxTemperatureC: number;
  readonly maxBedTemperatureC: number;
  readonly maxForceN: number;
  readonly maxTorqueNm: number;
  readonly maxProbeSpeedMmS: number;
  readonly maxVoltageV: number;
  readonly maxPressureBar: number;
  readonly maxDimensionMM: number;
  readonly minDimensionMM: number;
  readonly maxBuildEnvelopeMM: readonly [number, number, number];
  readonly warningRatio: number;
  readonly tightToleranceWarningMM: number;
  readonly looseToleranceRatioWarning: number;
}

export interface OperatorSafetyFinding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly field: string;
  readonly message: string;
  readonly value?: unknown;
  readonly limit?: unknown;
}

export interface OperatorSafetyReport {
  readonly status: 'pass' | 'warn' | 'refused';
  readonly checkedAt: string;
  readonly findings: readonly OperatorSafetyFinding[];
  readonly limits: OperatorSafetyLimits;
}

export interface OperatorAttachment {
  readonly name: string;
  readonly kind: OperatorAttachmentKind;
  readonly path?: string;
  readonly mimeType?: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
  readonly note?: string;
}

export interface OperatorMeasurementCollection {
  readonly collectedAt: string;
  readonly collectedBy: OperatorTicketActor;
  readonly pinnedDesignRevision: string;
  readonly pinnedPartId: string;
  readonly pinnedInstanceId?: string;
  readonly pinnedPointId: string;
  readonly pinDigest: string;
  readonly executionOutcome: OperatorExecutionOutcome;
  readonly measuredValue?: number | boolean;
  readonly measuredUnit?: string;
  readonly normalizedMeasuredValue?: number | boolean;
  readonly instrument?: string;
  readonly notes?: string;
  readonly attachments: readonly OperatorAttachment[];
}

export interface OperatorTicketVerdict {
  readonly status: OperatorTicketVerdictStatus;
  readonly evaluatedAt: string;
  readonly nominal: number | boolean;
  readonly measured: number | boolean | null;
  readonly unit?: string;
  readonly delta: number | null;
  readonly absDelta: number | null;
  readonly relativeDelta: number | null;
  readonly allowableMin: number | null;
  readonly allowableMax: number | null;
  readonly exceedance: number | null;
  readonly withinTolerance: boolean;
  readonly reason: string;
  readonly pinnedDesignRevision: string;
  readonly pinnedPointId: string;
  readonly pinDigest: string;
}

export type OperatorTraceEventKind =
  | 'ticket_issued'
  | 'action_started'
  | 'measurement_collected'
  | 'verdict_recorded'
  | 'marked_overdue'
  | 'ticket_expired'
  | 'ticket_cancelled';

export interface OperatorTraceEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly kind: OperatorTraceEventKind;
  readonly at: string;
  readonly actor: OperatorTicketActor;
  readonly designRevision: string;
  readonly summary: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly prevHash: string | null;
  readonly hash: string;
}

export interface OperatorTicketBody {
  readonly schema: typeof OPERATOR_TICKET_SCHEMA;
  readonly id: string;
  readonly action: OperatorTicketActionKind;
  readonly status: OperatorTicketStatus;
  readonly issuedAt: string;
  readonly issuedBy: OperatorTicketActor;
  readonly dueAt?: string;
  readonly pin: OperatorTicketPin;
  readonly instruction: string;
  readonly expected: OperatorExpectedSpec;
  readonly operatingParams?: OperatorOperatingParams;
  readonly safetyCheck: OperatorSafetyReport;
  readonly startedAt?: string;
  readonly startedBy?: OperatorTicketActor;
  readonly startNote?: string;
  readonly collection?: OperatorMeasurementCollection;
  readonly verdict?: OperatorTicketVerdict;
  readonly overdueAt?: string;
  readonly expiredAt?: string;
  readonly cancelledAt?: string;
  readonly cancelledBy?: OperatorTicketActor;
  readonly terminationReason?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
  readonly trace: readonly OperatorTraceEvent[];
}

export interface OperatorTicket extends OperatorTicketBody {
  readonly digest: string;
}

export interface OperatorTicketLedger {
  readonly schema: typeof OPERATOR_TICKET_LEDGER_SCHEMA;
  readonly updatedAt: string;
  readonly tickets: readonly OperatorTicket[];
}
