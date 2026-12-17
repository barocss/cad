// Unified CAM machine selection -> post-processor selection -> G-code emission -> release-gate workflow.
// Connects `machine-definition.ts`, `post-processor.ts`, and `gcode-release-gate.ts` in one callable flow
// with structured refusal records when machine limits or release-gate checks fail.

import type { CamToolpath } from './cam-toolpath.js';
import {
  BUILTIN_MACHINE_DEFINITIONS,
  validateGCodeAgainstMachine,
  validateToolpathAgainstMachine,
  type CamMachineDefinition,
  type CamMachineViolation,
} from './machine-definition.js';
import {
  resolvePostConfig,
  type CamPostConfigOverride,
  type CamPostDialect,
} from './post-processor.js';
import {
  CamGCodeReleaseGateError,
  emitGatedGCode,
  type CamGCodePolicyState,
  type CamGCodeReleaseArtifact,
  type CamGCodeReleaseMode,
  type CamGCodeReleaseOptions,
  type CamGCodeVerificationSummary,
} from './gcode-release-gate.js';
import type { EvidenceReport } from '@barocss/cad';

export type CamWorkflowFailureStage = 'machine' | 'release-gate' | 'gcode-machine';

export interface CamGCodeWorkflowOptions extends Omit<CamGCodeReleaseOptions, 'dialect' | 'postConfig' | 'mode'> {
  /** Builtin machine ID (e.g. 'desktop-grbl-3018') or a custom machine definition. Defaults to 'desktop-grbl-3018'. */
  readonly machine?: string | CamMachineDefinition;
  /** Optional post dialect override; defaults to the selected machine's `postDialect`. */
  readonly dialect?: CamPostDialect;
  /** Optional post configuration override layered on top of the resolved dialect. */
  readonly postConfig?: CamPostConfigOverride;
  /** Emission policy mode; defaults to `'preview'`. */
  readonly mode?: CamGCodeReleaseMode;
}

export interface CamGCodeWorkflowSuccess {
  readonly ok: true;
  readonly machineId: string;
  readonly dialect: CamPostDialect;
  readonly postId: string;
  readonly policyState: CamGCodePolicyState;
  readonly notForProduction: boolean;
  readonly artifact: CamGCodeReleaseArtifact;
  readonly machineViolations: readonly CamMachineViolation[];
  readonly gcodeMachineViolations: readonly CamMachineViolation[];
}

export interface CamGCodeWorkflowRefusal {
  readonly ok: false;
  readonly stage: CamWorkflowFailureStage;
  readonly code: 'MACHINE_NOT_FOUND' | 'MACHINE_LIMIT_VIOLATION' | 'CAM_GCODE_RELEASE_REFUSED' | 'GCODE_MACHINE_VIOLATION';
  readonly policyState: CamGCodePolicyState;
  readonly machineId: string;
  readonly dialect?: CamPostDialect;
  readonly reasons: readonly string[];
  readonly violations?: readonly CamMachineViolation[];
  readonly verification?: CamGCodeVerificationSummary;
  readonly evidenceReport?: EvidenceReport;
}

export type CamGCodeWorkflowResult = CamGCodeWorkflowSuccess | CamGCodeWorkflowRefusal;

/** Return all approved builtin machine definitions for UI/CLI machine selectors. */
export function listBuiltinCamMachines(): readonly CamMachineDefinition[] {
  return Object.values(BUILTIN_MACHINE_DEFINITIONS);
}

/** Resolve a builtin machine ID or pass through a custom machine definition. */
export function resolveCamMachine(
  machine: string | CamMachineDefinition = 'desktop-grbl-3018',
): CamMachineDefinition | null {
  if (typeof machine === 'string') {
    return BUILTIN_MACHINE_DEFINITIONS[machine] ?? null;
  }
  return machine;
}

function hasErrorViolation(violations: readonly CamMachineViolation[]): boolean {
  return violations.some(v => v.severity === 'error');
}

/**
 * Execute the end-to-end CAM emission workflow:
 * 1. Resolve machine definition and post-processor dialect/config.
 * 2. Validate toolpaths against machine travel, feed, spindle, and review-status limits.
 * 3. Emit G-code through `emitGatedGCode` enforcing `preview`/`verified`/`releasable` policy.
 * 4. Validate emitted G-code blocks back against machine limits.
 *
 * In `'preview'` mode, machine and verification findings are surfaced without blocking preview output.
 * In `'release'` mode, any error-level violation or failed release gate returns a structured refusal.
 */
export function runCamGCodeWorkflow(
  toolpaths: readonly CamToolpath[],
  options: CamGCodeWorkflowOptions = {},
): CamGCodeWorkflowResult {
  const mode: CamGCodeReleaseMode = options.mode ?? 'preview';
  const requestedMachineId = typeof options.machine === 'string'
    ? options.machine
    : (options.machine?.id ?? 'desktop-grbl-3018');

  const machine = resolveCamMachine(options.machine);
  if (!machine) {
    return {
      ok: false,
      stage: 'machine',
      code: 'MACHINE_NOT_FOUND',
      policyState: 'preview',
      machineId: requestedMachineId,
      reasons: [`Unknown machine definition '${requestedMachineId}'`],
    };
  }

  const dialect: CamPostDialect = options.dialect ?? machine.postDialect;
  const resolvedPost = resolvePostConfig(
    options.postConfig
      ? { ...options.postConfig, dialect }
      : { dialect },
  );

  // Step 2: Pre-emission toolpath check against machine envelope and limits.
  const machineViolations: CamMachineViolation[] = [];
  for (const tp of toolpaths) {
    const res = validateToolpathAgainstMachine(tp, machine);
    for (const v of res.violations) machineViolations.push(v);
  }
  if (mode === 'release' && hasErrorViolation(machineViolations)) {
    const errors = machineViolations.filter(v => v.severity === 'error');
    return {
      ok: false,
      stage: 'machine',
      code: 'MACHINE_LIMIT_VIOLATION',
      policyState: 'preview',
      machineId: machine.id,
      dialect,
      reasons: errors.map(v => `${v.code}: ${v.message}`),
      violations: machineViolations,
    };
  }

  // Step 3: Policy-gated G-code emission.
  let artifact: CamGCodeReleaseArtifact;
  try {
    artifact = emitGatedGCode(toolpaths, {
      ...options,
      dialect,
      postConfig: resolvedPost,
      mode,
    });
  } catch (err) {
    if (err instanceof CamGCodeReleaseGateError) {
      return {
        ok: false,
        stage: 'release-gate',
        code: err.code,
        policyState: err.policyState,
        machineId: machine.id,
        dialect,
        reasons: err.reasons,
        violations: machineViolations,
        verification: err.verification,
        evidenceReport: err.evidenceReport,
      };
    }
    throw err;
  }

  // Step 4: Post-emission G-code check against machine limits.
  const gcodeCheck = validateGCodeAgainstMachine(artifact.gcode, machine);
  const gcodeMachineViolations = gcodeCheck.violations;
  if (mode === 'release' && hasErrorViolation(gcodeMachineViolations)) {
    const errors = gcodeMachineViolations.filter(v => v.severity === 'error');
    return {
      ok: false,
      stage: 'gcode-machine',
      code: 'GCODE_MACHINE_VIOLATION',
      policyState: 'preview',
      machineId: machine.id,
      dialect,
      reasons: errors.map(v => `${v.code}: ${v.message}`),
      violations: gcodeMachineViolations,
      verification: artifact.verification,
      evidenceReport: artifact.evidenceReport,
    };
  }

  return {
    ok: true,
    machineId: machine.id,
    dialect,
    postId: artifact.postId,
    policyState: artifact.policyState,
    notForProduction: artifact.notForProduction,
    artifact,
    machineViolations,
    gcodeMachineViolations,
  };
}
