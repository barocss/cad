/**
 * Manufacturing job preparation freshness gate, two-stage warn/refuse check,
 * and hash-bound single-use approval/dispatch discipline.
 *
 * Slicing is delegated to an external slicer (not a built-in slicer).
 * Dispatch defaults to a simulation machine profile and fails closed.
 */

export const MANUFACTURING_JOB_SCHEMA = 'barocss-manufacturing-job' as const;
export const MANUFACTURING_JOB_VERSION = 1 as const;

export type CheckSeverity = 'warn' | 'refuse';

export type JobDispatchStatus =
  | 'prepared'
  | 'approved'
  | 'dispatched'
  | 'refused'
  | 'StartUnconfirmed';

export interface MachineProfile {
  readonly id: string;
  readonly name: string;
  readonly maxBuildMm: readonly [number, number, number];
  readonly simulated: boolean;
}

export interface DiagnosticIssue {
  readonly code: string;
  readonly severity: CheckSeverity;
  readonly metric: string;
  readonly cause: string;
  readonly fix: string;
}

export interface ManufacturingJobInput {
  readonly jobId: string;
  readonly artifactHash: string;
  readonly reportHash: string;
  readonly material: string;
  readonly machineProfile: MachineProfile;
  readonly openQuestions?: readonly string[];
  readonly failedChecks?: readonly DiagnosticIssue[];
  readonly assemblyMethod?: string | null;
  readonly externalSlicer?: boolean;
}

export interface ManufacturingJob {
  readonly schema: typeof MANUFACTURING_JOB_SCHEMA;
  readonly version: typeof MANUFACTURING_JOB_VERSION;
  readonly jobId: string;
  readonly artifactHash: string;
  readonly reportHash: string;
  readonly material: string;
  readonly machineProfile: MachineProfile;
  readonly externalSlicer: boolean;
  readonly status: JobDispatchStatus;
}

export interface PrepareJobResult {
  readonly ok: boolean;
  readonly job?: ManufacturingJob;
  readonly refusals: readonly DiagnosticIssue[];
}

export interface TwoStageCheckResult {
  readonly ok: boolean;
  readonly warnings: readonly DiagnosticIssue[];
  readonly refusals: readonly DiagnosticIssue[];
}

export interface JobApprovalRecord {
  readonly approvalId: string;
  readonly jobId: string;
  readonly artifactHash: string;
  readonly machineId: string;
  readonly singleUse: true;
  consumed: boolean;
  revoked: boolean;
}

export interface DispatchAttemptResult {
  readonly ok: boolean;
  readonly status: JobDispatchStatus;
  readonly resendAllowed: boolean;
  readonly refusal?: DiagnosticIssue;
}

export const DEFAULT_ALLOWED_GCODE_COMMANDS: readonly string[] = Object.freeze([
  'G0',
  'G1',
  'G2',
  'G3',
  'G4',
  'G20',
  'G21',
  'G28',
  'G90',
  'G91',
  'G92',
  'M82',
  'M83',
  'M84',
  'M104',
  'M106',
  'M107',
  'M109',
  'M140',
  'M190',
]);

/** Default simulation machine profile (fail-closed safe baseline). */
export const DEFAULT_SIMULATION_MACHINE: MachineProfile = Object.freeze({
  id: 'sim-printer-250',
  name: 'Simulation Machine (250x250x250 mm)',
  maxBuildMm: [250, 250, 250] as const,
  simulated: true,
});

function isSha256Like(hash: string): boolean {
  return typeof hash === 'string' && /^[a-f0-9]{16,64}$/i.test(hash.trim());
}

/**
 * Prepare a manufacturing job bound by input hashes (not mtime).
 * Collects every refusal reason rather than stopping on the first failure.
 */
export function prepareManufacturingJob(input: ManufacturingJobInput): PrepareJobResult {
  const refusals: DiagnosticIssue[] = [];

  if (!input.jobId || !input.jobId.trim()) {
    refusals.push({
      code: 'MISSING_JOB_ID',
      severity: 'refuse',
      metric: 'jobId=empty',
      cause: 'Manufacturing job id is missing.',
      fix: 'Provide a non-empty unique jobId.',
    });
  }
  if (!isSha256Like(input.artifactHash)) {
    refusals.push({
      code: 'INVALID_ARTIFACT_HASH',
      severity: 'refuse',
      metric: `artifactHash.length=${String(input.artifactHash ?? '').length}`,
      cause: 'Artifact content hash is missing or malformed.',
      fix: 'Compute and pass the hex content hash of the exported manufacturing artifact.',
    });
  }
  if (!isSha256Like(input.reportHash)) {
    refusals.push({
      code: 'INVALID_REPORT_HASH',
      severity: 'refuse',
      metric: `reportHash.length=${String(input.reportHash ?? '').length}`,
      cause: 'Verification report hash is missing or malformed.',
      fix: 'Re-run model evaluation from source and bind the resulting report hash.',
    });
  }
  if (!input.material || !input.material.trim()) {
    refusals.push({
      code: 'MISSING_MATERIAL',
      severity: 'refuse',
      metric: 'material=empty',
      cause: 'Material specification is missing.',
      fix: 'Assign an explicit material before preparing the job.',
    });
  }
  if (!input.assemblyMethod || !input.assemblyMethod.trim()) {
    refusals.push({
      code: 'UNSPECIFIED_ASSEMBLY_METHOD',
      severity: 'refuse',
      metric: 'assemblyMethod=unset',
      cause: 'Assembly method is undecided.',
      fix: 'Set an explicit assemblyMethod before releasing the job.',
    });
  }
  const openQuestions = input.openQuestions ?? [];
  if (openQuestions.length > 0) {
    refusals.push({
      code: 'OPEN_QUESTIONS_PRESENT',
      severity: 'refuse',
      metric: `openQuestions=${openQuestions.length}`,
      cause: `Unresolved open question(s): ${openQuestions.join('; ')}.`,
      fix: 'Resolve and close every open question before preparing the job.',
    });
  }
  const failedChecks = input.failedChecks ?? [];
  for (const check of failedChecks) {
    refusals.push({
      ...check,
      severity: 'refuse',
    });
  }

  if (refusals.length > 0) {
    return { ok: false, refusals };
  }

  return {
    ok: true,
    refusals: [],
    job: {
      schema: MANUFACTURING_JOB_SCHEMA,
      version: MANUFACTURING_JOB_VERSION,
      jobId: input.jobId,
      artifactHash: input.artifactHash,
      reportHash: input.reportHash,
      material: input.material,
      machineProfile: input.machineProfile,
      externalSlicer: input.externalSlicer ?? true,
      status: 'prepared',
    },
  };
}

/** Check G-code command lines against an explicit allowlist. */
export function validateGcodeAllowlist(
  lines: readonly string[],
  allowlist: readonly string[] = DEFAULT_ALLOWED_GCODE_COMMANDS,
): readonly DiagnosticIssue[] {
  const allowed = new Set(allowlist.map(c => c.toUpperCase()));
  const issues: DiagnosticIssue[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].split(';')[0].trim();
    if (!trimmed) continue;
    const token = trimmed.split(/\s+/)[0].toUpperCase();
    if (!allowed.has(token)) {
      issues.push({
        code: 'DISALLOWED_GCODE_COMMAND',
        severity: 'refuse',
        metric: `line=${i + 1}, command=${token}`,
        cause: `Command "${token}" is not in the machine G-code allowlist.`,
        fix: `Remove "${token}" or update the machine allowlist after review.`,
      });
    }
  }
  return issues;
}

/** Combine stage-1 model checks and stage-2 manufacturing file checks into warn/refuse sets. */
export function evaluateTwoStageCheck(
  modelIssues: readonly DiagnosticIssue[],
  fileIssues: readonly DiagnosticIssue[],
): TwoStageCheckResult {
  const warnings: DiagnosticIssue[] = [];
  const refusals: DiagnosticIssue[] = [];
  for (const issue of [...modelIssues, ...fileIssues]) {
    if (issue.severity === 'refuse') refusals.push(issue);
    else warnings.push(issue);
  }
  return {
    ok: refusals.length === 0,
    warnings,
    refusals,
  };
}

/** Issue a single-use approval bound to artifact hash and machine id. */
export function issueJobApproval(
  job: ManufacturingJob,
  approvalId: string,
): JobApprovalRecord {
  return {
    approvalId,
    jobId: job.jobId,
    artifactHash: job.artifactHash,
    machineId: job.machineProfile.id,
    singleUse: true,
    consumed: false,
    revoked: false,
  };
}

/**
 * Re-verify hash and approval state immediately before dispatch.
 * Fail-closed: revokes approval on refusal and marks lost responses as StartUnconfirmed.
 */
export function dispatchManufacturingJob(
  job: ManufacturingJob,
  approval: JobApprovalRecord,
  currentArtifactHash: string,
  targetMachineId: string,
  sendOutcome: 'accepted' | 'lost_response' = 'accepted',
): DispatchAttemptResult {
  const refuse = (code: string, metric: string, cause: string, fix: string): DispatchAttemptResult => {
    approval.revoked = true;
    return {
      ok: false,
      status: 'refused',
      resendAllowed: false,
      refusal: { code, severity: 'refuse', metric, cause, fix },
    };
  };

  if (approval.revoked) {
    return {
      ok: false,
      status: 'refused',
      resendAllowed: false,
      refusal: {
        code: 'APPROVAL_REVOKED',
        severity: 'refuse',
        metric: `approvalId=${approval.approvalId}`,
        cause: 'Approval has been revoked after a prior refusal.',
        fix: 'Re-prepare the job and obtain a fresh approval.',
      },
    };
  }
  if (approval.consumed) {
    return refuse(
      'APPROVAL_ALREADY_CONSUMED',
      `approvalId=${approval.approvalId}`,
      'Single-use approval was already consumed.',
      'Obtain a new approval for any additional manufacturing run.',
    );
  }
  if (approval.jobId !== job.jobId) {
    return refuse(
      'JOB_ID_MISMATCH',
      `expected=${job.jobId}, actual=${approval.jobId}`,
      'Approval belongs to a different job.',
      'Use the approval bound to this jobId.',
    );
  }
  if (approval.machineId !== targetMachineId || job.machineProfile.id !== targetMachineId) {
    return refuse(
      'MACHINE_MISMATCH',
      `expected=${approval.machineId}, actual=${targetMachineId}`,
      'Target machine does not match the approved machine profile.',
      'Switch to the approved machine or re-approve for the new machine.',
    );
  }
  if (currentArtifactHash !== job.artifactHash || currentArtifactHash !== approval.artifactHash) {
    return refuse(
      'ARTIFACT_HASH_CHANGED',
      `approved=${approval.artifactHash}, current=${currentArtifactHash}`,
      'Artifact content changed after approval.',
      'Re-prepare checks and obtain a new approval for the modified artifact hash.',
    );
  }

  approval.consumed = true;
  if (sendOutcome === 'lost_response') {
    return {
      ok: false,
      status: 'StartUnconfirmed',
      resendAllowed: false,
      refusal: {
        code: 'START_UNCONFIRMED',
        severity: 'refuse',
        metric: `jobId=${job.jobId}`,
        cause: 'Machine start response was lost; automatic resend is forbidden.',
        fix: 'Inspect the machine state manually before issuing any new job.',
      },
    };
  }

  return {
    ok: true,
    status: 'dispatched',
    resendAllowed: false,
  };
}
