// G-code Release Policy Gate (#3742) & CNC Safety Contract Enforcement (#3751).
// Enforces NOT FOR PRODUCTION watermarking, 3-check verification evidence (Z-map simulation,
// toolpath clearance, and emitted G-code replay), SHA-256 hash binding (#3705 / #3711),
// and explicit bypass audit trails across CAM G-code emission paths.
// Canonical policy & safety contract: docs/cnc-safety-contract.md

import {
  buildEvidenceReport,
  computeExportSha256,
  type EvidenceCheckInput,
  type EvidenceReport,
} from '@barocss/cad';
import {
  resolvePostConfig,
  type CamPostDialect,
} from './post-processor.js';
import {
  auditGCodeSafetyModals,
  emitGCodeWithOffsets,
  simulateCutZMap,
  validateCamToolpathClearance,
  validateGCodeRapidClearance,
  type CamClearanceOptions,
  type CamClearanceValidationResult,
  type CamCutSimulationResult,
  type CamGCodeOptions,
  type CamGCodeReplayOptions,
  type CamGCodeValidationResult,
  type CamOffsetAssumption,
  type CamOffsetInspectionReport,
  type CamToolpath,
  type CamZMapSpec,
} from './cam-toolpath.js';

export const CNC_SAFETY_CONTRACT_DOC = 'docs/cnc-safety-contract.md' as const;
export const GCODE_RELEASE_GATE_VERSION = 'barocss-cam-gate-v1' as const;
export const GCODE_PREVIEW_BANNER =
  'NOT FOR PRODUCTION - Preview G-code without complete verification evidence (see docs/cnc-safety-contract.md)' as const;
export const CNC_VERIFICATION_AID_NOTICE =
  'Verification is an aid, not a safety guarantee. Operator is responsible for machine, stock, workholding, tooling, controller setup, feeds/speeds, and dry-run/air-cut testing (docs/cnc-safety-contract.md).' as const;

export type CamGCodePolicyState = 'preview' | 'verified' | 'releasable';
export type CamGCodeReleaseMode = 'preview' | 'release';

export interface CamGCodePolicyBypassInput {
  /** Mandatory non-empty explanation recorded in both metadata and G-code header comments. */
  readonly reason: string;
  /** Optional operator/system identifier requesting the bypass. */
  readonly actor?: string;
  /** Optional ISO-8601 timestamp (defaults to current UTC timestamp). */
  readonly timestampIso?: string;
}

export interface CamGCodePolicyBypassRecord {
  readonly bypassed: true;
  readonly reason: string;
  readonly actor?: string;
  readonly timestampIso: string;
}

export interface CamGCodeGateEvidenceInput {
  /** Optional Z-map stock spec to run `simulateCutZMap` automatically per active toolpath. */
  readonly stock?: CamZMapSpec;
  /** Optional pre-computed Z-map simulation results (one or more toolpaths). */
  readonly simulationResults?: readonly CamCutSimulationResult[];
  /** Optional clearance validation options to run `validateCamToolpathClearance` automatically. */
  readonly clearance?: CamClearanceOptions;
  /** Optional pre-computed clearance validation results. */
  readonly clearanceResults?: readonly CamClearanceValidationResult[];
  /** Optional replay options for `validateGCodeRapidClearance` (runs automatically when provided or when `stock`/`clearance` is given). */
  readonly replay?: CamGCodeReplayOptions;
  /** Optional pre-computed G-code replay validation result. */
  readonly replayResult?: CamGCodeValidationResult;
  /** Set false to explicitly skip automatic replay check (marks replay as NOT_RUN). */
  readonly autoReplay?: boolean;
}

export interface CamGCodeReleaseOptions extends CamGCodeOptions {
  /**
   * Emission policy mode:
   * - `'preview'` (default): never throws on missing/failed evidence; forces `preview` + `NOT FOR PRODUCTION` watermark.
   * - `'release'`: requires all 3 verification checks to PASS; refuses with `CamGCodeReleaseGateError` otherwise unless `bypass` is provided.
   */
  readonly mode?: CamGCodeReleaseMode;
  /** Verification inputs or pre-computed verification results bound to the emitted G-code. */
  readonly verification?: CamGCodeGateEvidenceInput;
  /**
   * Explicit audit-logged bypass for `release` mode. Bypassed outputs ALWAYS remain
   * `policyState: 'preview'` with `notForProduction: true` and carry a header + metadata audit record.
   */
  readonly bypass?: CamGCodePolicyBypassInput;
}

export interface CamGCodeVerificationSummary {
  readonly zmap: {
    readonly executed: boolean;
    readonly passed: boolean;
    readonly gougeCount: number;
    readonly maxGougeDepthMM: number;
    readonly rapidCollisionCount: number;
  };
  readonly clearance: {
    readonly executed: boolean;
    readonly passed: boolean;
    readonly rapidMovesChecked: number;
    readonly collisionCount: number;
    readonly maxPenetrationMM: number;
  };
  readonly replay: {
    readonly executed: boolean;
    readonly passed: boolean;
    readonly totalBlocks: number;
    readonly rapidMovesChecked: number;
    readonly feedMovesChecked: number;
    readonly collisionCount: number;
    readonly modalErrorCount: number;
  };
  readonly allPassed: boolean;
}

export interface CamGCodeReleaseArtifact {
  readonly schema: 'barocss-cam-gcode-artifact';
  readonly gateVersion: typeof GCODE_RELEASE_GATE_VERSION;
  readonly contractDoc: typeof CNC_SAFETY_CONTRACT_DOC;
  readonly dialect: CamPostDialect;
  readonly postId: string;
  readonly jobHash: string;
  readonly policyState: CamGCodePolicyState;
  readonly notForProduction: boolean;
  readonly banner?: string;
  readonly safetyNotice: string;
  readonly gcode: string;
  readonly gcodeSha256: string;
  readonly evidenceSha256: string;
  readonly releaseBundleSha256: string;
  readonly verification: CamGCodeVerificationSummary;
  readonly evidenceReport: EvidenceReport;
  readonly blockingReasons: readonly string[];
  /** WCS & tool offset inspection metadata from the post-processor (#4945). */
  readonly offsetInspection: CamOffsetInspectionReport;
  /** Explicit undeclared WCS / H / D assumptions recorded during emission (#4945). */
  readonly undeclaredAssumptions: readonly CamOffsetAssumption[];
  readonly bypass?: CamGCodePolicyBypassRecord;
}

export class CamGCodeReleaseGateError extends Error {
  readonly code = 'CAM_GCODE_RELEASE_REFUSED' as const;
  readonly policyState: CamGCodePolicyState;
  readonly reasons: readonly string[];
  readonly evidenceReport: EvidenceReport;
  readonly verification: CamGCodeVerificationSummary;

  constructor(
    reasons: readonly string[],
    evidenceReport: EvidenceReport,
    verification: CamGCodeVerificationSummary,
  ) {
    super(
      `G-code release gate refused emission (${reasons.join('; ')}) — see ${CNC_SAFETY_CONTRACT_DOC}`,
    );
    this.name = 'CamGCodeReleaseGateError';
    this.policyState = 'preview';
    this.reasons = reasons;
    this.evidenceReport = evidenceReport;
    this.verification = verification;
  }
}

function sanitizeHeaderComment(raw: string): string {
  return String(raw).replace(/[\r\n\0()]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function injectPolicyHeader(
  rawGcode: string,
  programPercentDelimiters: boolean,
  commentStyle: 'parentheses' | 'semicolon',
  headerComments: readonly string[],
): string {
  const lines = rawGcode.split('\n');
  let insertIdx = 0;
  if (programPercentDelimiters) {
    if (lines[insertIdx] === '%') insertIdx++;
    if (lines[insertIdx] && /^O\d+$/i.test(lines[insertIdx].trim())) insertIdx++;
  }
  const formatted = headerComments.map(c =>
    commentStyle === 'semicolon' ? `; ${sanitizeHeaderComment(c)}` : `(${sanitizeHeaderComment(c)})`,
  );
  const merged = [...lines.slice(0, insertIdx), ...formatted, ...lines.slice(insertIdx)];
  return merged.join('\n');
}

function computeReleaseBundleSha256(input: {
  readonly gateVersion: string;
  readonly contractDoc: string;
  readonly policyState: CamGCodePolicyState;
  readonly notForProduction: boolean;
  readonly gcodeSha256: string;
  readonly evidenceSha256: string;
  readonly bypass?: CamGCodePolicyBypassRecord;
}): string {
  const canonical = JSON.stringify({
    gateVersion: input.gateVersion,
    contractDoc: input.contractDoc,
    policyState: input.policyState,
    notForProduction: input.notForProduction,
    gcodeSha256: input.gcodeSha256,
    evidenceSha256: input.evidenceSha256,
    bypass: input.bypass ?? null,
  });
  return computeExportSha256(canonical);
}

/**
 * Emits policy-gated ISO / Fanuc / GRBL G-code with explicit policy state metadata,
 * mandatory 3-check verification evidence (Z-map simulation, clearance validation,
 * and emitted G-code replay), SHA-256 hash binding, and `NOT FOR PRODUCTION` watermarking
 * whenever verification is incomplete, failed, or bypassed (#3742, #3751).
 */
export function emitGatedGCode(
  toolpaths: readonly CamToolpath[],
  options: CamGCodeReleaseOptions = {},
): CamGCodeReleaseArtifact {
  const effectiveWcs = options.wcs ?? options.offsets?.workOffsets.activeWcs ?? options.postConfig?.wcs;
  const resolvedPost = resolvePostConfig(
    options.postConfig
      ? {
          ...options.postConfig,
          ...(options.dialect ? { dialect: options.dialect } : {}),
          ...(options.units ? { units: options.units } : {}),
          ...(effectiveWcs ? { wcs: effectiveWcs } : {}),
          ...(options.decimals !== undefined ? { decimals: options.decimals } : {}),
        }
      : {
          dialect: options.dialect ?? 'grbl',
          ...(options.units ? { units: options.units } : {}),
          ...(effectiveWcs ? { wcs: effectiveWcs } : {}),
          ...(options.decimals !== undefined ? { decimals: options.decimals } : {}),
        },
  );
  const dialect = resolvedPost.dialect;
  const mode: CamGCodeReleaseMode = options.mode ?? 'preview';
  const verificationInput = options.verification;

  let bypassRecord: CamGCodePolicyBypassRecord | undefined;
  if (options.bypass !== undefined) {
    const reason = options.bypass.reason?.trim() ?? '';
    if (!reason) {
      throw new RangeError('emitGatedGCode: bypass.reason must be a non-empty string');
    }
    bypassRecord = {
      bypassed: true,
      reason,
      ...(options.bypass.actor ? { actor: options.bypass.actor.trim() } : {}),
      timestampIso: options.bypass.timestampIso ?? new Date().toISOString(),
    };
  }

  const jobHash = computeExportSha256(
    JSON.stringify({
      postId: resolvedPost.id,
      dialect,
      units: resolvedPost.units,
      wcs: resolvedPost.wcs,
      programName: options.programName ?? 'BAROCSS_CAM',
      toolpaths: toolpaths.map(tp => ({
        operation: tp.operation,
        tool: tp.tool,
        params: tp.params,
        moveCount: tp.moves.length,
      })),
    }),
  );

  const rawEmit = emitGCodeWithOffsets(toolpaths, {
    ...options,
    postConfig: resolvedPost,
    dialect,
  });
  const rawGcode = rawEmit.gcode;
  const offsetInspection = rawEmit.offsetInspection;
  const undeclaredAssumptions = rawEmit.undeclaredAssumptions;
  const activeToolpaths = toolpaths.filter(tp => tp.moves.length > 0);
  const blockingReasons: string[] = [];

  // 1) Z-map simulation check (gouge === 0 and rapid-in-stock / rapid collisions === 0)
  let zmapResults: readonly CamCutSimulationResult[] | null = null;
  if (verificationInput?.simulationResults && verificationInput.simulationResults.length > 0) {
    zmapResults = verificationInput.simulationResults;
  } else if (verificationInput?.stock && activeToolpaths.length > 0) {
    zmapResults = activeToolpaths.map(tp => simulateCutZMap(tp, verificationInput.stock!));
  }

  let zmapExecuted = false;
  let zmapPassed = false;
  let zmapGougeCount = 0;
  let zmapMaxGougeDepthMM = 0;
  let zmapRapidCollisions = 0;
  const checks: EvidenceCheckInput[] = [];

  if (zmapResults) {
    zmapExecuted = true;
    for (const sim of zmapResults) {
      zmapGougeCount += sim.gougeCount;
      if (sim.maxGougeDepthMM > zmapMaxGougeDepthMM) zmapMaxGougeDepthMM = sim.maxGougeDepthMM;
      zmapRapidCollisions += sim.rapidCollisionCount;
    }
    zmapPassed = zmapGougeCount === 0 && zmapRapidCollisions === 0;
    if (!zmapPassed) {
      if (zmapGougeCount > 0) {
        blockingReasons.push(
          `Z-map simulation detected ${zmapGougeCount} gouge(s) (max ${zmapMaxGougeDepthMM.toFixed(4)} mm)`,
        );
      }
      if (zmapRapidCollisions > 0) {
        blockingReasons.push(
          `Z-map simulation detected ${zmapRapidCollisions} rapid-in-stock/fixture collision(s)`,
        );
      }
    }
    checks.push({
      id: 'cam.zmap_simulation',
      name: 'Z-map cut simulation (gouge and rapid-in-stock)',
      status: zmapPassed ? 'PASS' : 'FAIL',
      observation: {
        metric: 'gouge_and_rapid_collisions',
        observed: zmapGougeCount + zmapRapidCollisions,
        expected: 0,
        unit: 'count',
        detail: `gougeCount=${zmapGougeCount}, maxGougeDepthMM=${zmapMaxGougeDepthMM.toFixed(4)}, rapidCollisionCount=${zmapRapidCollisions}`,
      },
      ...(zmapPassed ? {} : { gap: 'failed', reason: blockingReasons[blockingReasons.length - 1] }),
    });
  } else {
    blockingReasons.push('Z-map cut simulation evidence missing (NOT_RUN)');
    checks.push({
      id: 'cam.zmap_simulation',
      name: 'Z-map cut simulation (gouge and rapid-in-stock)',
      status: 'NOT_RUN',
      gap: 'not_attempted',
      reason: 'No Z-map stock spec or simulation result provided',
    });
  }

  // 2) Toolpath clearance validation check
  let clearanceResults: readonly CamClearanceValidationResult[] | null = null;
  if (verificationInput?.clearanceResults && verificationInput.clearanceResults.length > 0) {
    clearanceResults = verificationInput.clearanceResults;
  } else if ((verificationInput?.clearance || verificationInput?.stock) && activeToolpaths.length > 0) {
    const clrOpts: CamClearanceOptions = {
      ...(verificationInput.stock ? { stock: verificationInput.stock } : {}),
      ...(verificationInput.clearance ?? {}),
    };
    clearanceResults = activeToolpaths.map(tp => validateCamToolpathClearance(tp, clrOpts));
  }

  let clearanceExecuted = false;
  let clearancePassed = false;
  let clearanceRapidMoves = 0;
  let clearanceCollisions = 0;
  let clearanceMaxPen = 0;

  if (clearanceResults) {
    clearanceExecuted = true;
    clearancePassed = true;
    for (const res of clearanceResults) {
      clearanceRapidMoves += res.rapidMovesChecked;
      clearanceCollisions += res.collisions.length;
      if (res.maxPenetrationMM > clearanceMaxPen) clearanceMaxPen = res.maxPenetrationMM;
      if (!res.ok) clearancePassed = false;
    }
    if (!clearancePassed) {
      const zeroClearanceMsgs = clearanceResults
        .flatMap(r => r.collisions)
        .filter(c => c.target === 'zero-clearance-hole')
        .map(c => c.message);
      if (zeroClearanceMsgs.length > 0) {
        blockingReasons.push(
          `Toolpath clearance validation detected ${zeroClearanceMsgs.length} zero-clearance/oversized internal hole violation(s): ${zeroClearanceMsgs.join('; ')}`,
        );
      } else {
        blockingReasons.push(
          `Toolpath clearance validation detected ${clearanceCollisions} collision(s) (max penetration ${clearanceMaxPen.toFixed(4)} mm)`,
        );
      }
    }
    checks.push({
      id: 'cam.clearance_validation',
      name: 'Toolpath rapid clearance and fixture/holder validation',
      status: clearancePassed ? 'PASS' : 'FAIL',
      observation: {
        metric: 'clearance_collisions',
        observed: clearanceCollisions,
        expected: 0,
        unit: 'count',
        detail: `rapidMovesChecked=${clearanceRapidMoves}, maxPenetrationMM=${clearanceMaxPen.toFixed(4)}`,
      },
      ...(clearancePassed ? {} : { gap: 'failed', reason: blockingReasons[blockingReasons.length - 1] }),
    });
  } else {
    blockingReasons.push('Toolpath clearance validation evidence missing (NOT_RUN)');
    checks.push({
      id: 'cam.clearance_validation',
      name: 'Toolpath rapid clearance and fixture/holder validation',
      status: 'NOT_RUN',
      gap: 'not_attempted',
      reason: 'No clearance validation options or pre-computed result provided',
    });
  }

  // 3) Emitted G-code replay validation check
  let replayResult: CamGCodeValidationResult | null = null;
  if (verificationInput?.replayResult) {
    replayResult = verificationInput.replayResult;
  } else if (
    verificationInput &&
    verificationInput.autoReplay !== false &&
    activeToolpaths.length > 0 &&
    (verificationInput.replay !== undefined ||
      verificationInput.stock !== undefined ||
      verificationInput.clearance !== undefined)
  ) {
    const toolTable = new Map<number, CamToolpath['tool']>();
    for (const tp of activeToolpaths) {
      if (typeof tp.tool.number === 'number') {
        toolTable.set(tp.tool.number, tp.tool);
      }
    }
    if (verificationInput.replay?.toolTable) {
      if (verificationInput.replay.toolTable instanceof Map) {
        for (const [k, v] of verificationInput.replay.toolTable) toolTable.set(k, v);
      } else {
        for (const [k, v] of Object.entries(verificationInput.replay.toolTable)) {
          toolTable.set(Number(k), v);
        }
      }
    }
    const replayOffsets = verificationInput.replay?.offsets ?? options.offsets;
    const replayOpts: CamGCodeReplayOptions = {
      dialect,
      postConfig: verificationInput.replay?.postConfig ?? resolvedPost,
      units: verificationInput.replay?.units ?? resolvedPost.units,
      fixtures: verificationInput.replay?.fixtures ?? verificationInput.clearance?.fixtures ?? verificationInput.stock?.fixtures,
      holder: verificationInput.replay?.holder ?? verificationInput.clearance?.holder ?? verificationInput.stock?.holder,
      startPosition: verificationInput.replay?.startPosition ?? verificationInput.clearance?.startPosition,
      clearanceMarginMM: verificationInput.replay?.clearanceMarginMM ?? verificationInput.clearance?.clearanceMarginMM,
      toolTable,
      ...(replayOffsets ? { offsets: replayOffsets } : {}),
      requireSafetyModals: true,
    };
    replayResult = validateGCodeRapidClearance(rawGcode, activeToolpaths[0].tool, replayOpts);
  }

  // Permanent CNC safety modal post-condition invariant (#5449, #4945):
  // Even when a pre-computed replayResult is supplied, verify the emitted G-code itself
  // declares required safety modals (G90, G21|G20, G17, G54..G59 / G54.1 P1..P48, and Fanuc/ATC G43 Hn).
  const safetyOffsets = verificationInput?.replay?.offsets ?? options.offsets;
  const safetyModalAudit = activeToolpaths.length > 0
    ? auditGCodeSafetyModals(rawGcode, resolvedPost, safetyOffsets)
    : { ok: true, errors: [] as readonly string[] };

  let replayExecuted = false;
  let replayPassed = false;
  let replayTotalBlocks = 0;
  let replayRapidMoves = 0;
  let replayFeedMoves = 0;
  let replayCollisions = 0;
  let replayModalErrors = 0;

  if (replayResult) {
    replayExecuted = true;
    const extraSafetyErrors = verificationInput?.replayResult ? safetyModalAudit.errors : [];
    const combinedModalErrorCount = replayResult.modalErrors.length + extraSafetyErrors.length;
    replayPassed = replayResult.ok && safetyModalAudit.ok;
    replayTotalBlocks = replayResult.totalBlocks;
    replayRapidMoves = replayResult.rapidMovesChecked;
    replayFeedMoves = replayResult.feedMovesChecked;
    replayCollisions = replayResult.collisions.length;
    replayModalErrors = combinedModalErrorCount;
    if (!replayPassed) {
      const modalDetail = safetyModalAudit.errors.length > 0
        ? `: ${safetyModalAudit.errors.join('; ')}`
        : '';
      blockingReasons.push(
        `Emitted G-code replay validation failed (${replayCollisions} rapid collision(s), ${replayModalErrors} modal error(s))${modalDetail}`,
      );
    }
    checks.push({
      id: 'cam.gcode_replay',
      name: 'Emitted G-code modal and rapid clearance replay',
      status: replayPassed ? 'PASS' : 'FAIL',
      observation: {
        metric: 'replay_errors_and_collisions',
        observed: replayCollisions + replayModalErrors,
        expected: 0,
        unit: 'count',
        detail: `totalBlocks=${replayTotalBlocks}, rapidMoves=${replayRapidMoves}, feedMoves=${replayFeedMoves}, collisions=${replayCollisions}, modalErrors=${replayModalErrors}`,
      },
      ...(replayPassed ? {} : { gap: 'failed', reason: blockingReasons[blockingReasons.length - 1] }),
    });
  } else {
    blockingReasons.push('Emitted G-code replay validation evidence missing (NOT_RUN)');
    checks.push({
      id: 'cam.gcode_replay',
      name: 'Emitted G-code modal and rapid clearance replay',
      status: 'NOT_RUN',
      gap: 'not_attempted',
      reason: 'Emitted G-code replay validation was not executed',
    });
  }

  const allPassed = zmapExecuted && zmapPassed && clearanceExecuted && clearancePassed && replayExecuted && replayPassed;
  const verification: CamGCodeVerificationSummary = {
    zmap: {
      executed: zmapExecuted,
      passed: zmapPassed,
      gougeCount: zmapGougeCount,
      maxGougeDepthMM: zmapMaxGougeDepthMM,
      rapidCollisionCount: zmapRapidCollisions,
    },
    clearance: {
      executed: clearanceExecuted,
      passed: clearancePassed,
      rapidMovesChecked: clearanceRapidMoves,
      collisionCount: clearanceCollisions,
      maxPenetrationMM: clearanceMaxPen,
    },
    replay: {
      executed: replayExecuted,
      passed: replayPassed,
      totalBlocks: replayTotalBlocks,
      rapidMovesChecked: replayRapidMoves,
      feedMovesChecked: replayFeedMoves,
      collisionCount: replayCollisions,
      modalErrorCount: replayModalErrors,
    },
    allPassed,
  };

  const evidenceReport = buildEvidenceReport({
    checkerVersion: GCODE_RELEASE_GATE_VERSION,
    surface: 'validator',
    strict: true,
    checks,
    inputs: {
      artifactBytes: rawGcode,
      extra: {
        dialect,
        mode,
        contractDoc: CNC_SAFETY_CONTRACT_DOC,
        toolpathCount: activeToolpaths.length,
      },
    },
  });

  if (mode === 'release' && !allPassed && !bypassRecord) {
    throw new CamGCodeReleaseGateError(blockingReasons, evidenceReport, verification);
  }

  const policyState: CamGCodePolicyState =
    bypassRecord !== undefined
      ? 'preview'
      : allPassed
        ? (mode === 'release' ? 'releasable' : 'verified')
        : 'preview';
  const notForProduction = policyState !== 'releasable';
  const banner = notForProduction ? GCODE_PREVIEW_BANNER : undefined;

  const headerComments: string[] = [
    `POLICY: ${policyState.toUpperCase()} | NOT_FOR_PRODUCTION: ${String(notForProduction)} | CONTRACT: ${CNC_SAFETY_CONTRACT_DOC}`,
  ];
  if (banner) {
    headerComments.push(banner);
  }
  headerComments.push(`NOTICE: ${CNC_VERIFICATION_AID_NOTICE}`);
  if (bypassRecord) {
    const actorPart = bypassRecord.actor ? ` | ACTOR: ${bypassRecord.actor}` : '';
    headerComments.push(`POLICY BYPASS: ${bypassRecord.reason}${actorPart} | AT: ${bypassRecord.timestampIso}`);
  }
  headerComments.push(`JOB SHA256: ${jobHash}`);
  headerComments.push(`EVIDENCE SHA256: ${evidenceReport.inputHashes.combinedHash}`);

  const finalRawGcode = emitGCodeWithOffsets(toolpaths, {
    ...options,
    postConfig: resolvedPost,
    dialect,
    templateContext: {
      ...options.templateContext,
      policyState,
      jobHash,
      evidenceHash: evidenceReport.inputHashes.combinedHash,
      notForProduction,
    },
  }).gcode;
  const gcode = injectPolicyHeader(
    finalRawGcode,
    resolvedPost.programPercentDelimiters,
    resolvedPost.commentStyle,
    headerComments,
  );
  const gcodeSha256 = computeExportSha256(gcode);
  const evidenceSha256 = evidenceReport.inputHashes.combinedHash;
  const releaseBundleSha256 = computeReleaseBundleSha256({
    gateVersion: GCODE_RELEASE_GATE_VERSION,
    contractDoc: CNC_SAFETY_CONTRACT_DOC,
    policyState,
    notForProduction,
    gcodeSha256,
    evidenceSha256,
    bypass: bypassRecord,
  });

  return {
    schema: 'barocss-cam-gcode-artifact',
    gateVersion: GCODE_RELEASE_GATE_VERSION,
    contractDoc: CNC_SAFETY_CONTRACT_DOC,
    dialect,
    postId: resolvedPost.id,
    jobHash,
    policyState,
    notForProduction,
    ...(banner ? { banner } : {}),
    safetyNotice: CNC_VERIFICATION_AID_NOTICE,
    gcode,
    gcodeSha256,
    evidenceSha256,
    releaseBundleSha256,
    verification,
    evidenceReport,
    blockingReasons,
    offsetInspection,
    undeclaredAssumptions,
    ...(bypassRecord ? { bypass: bypassRecord } : {}),
  };
}

export interface CamGCodeBindingCheckResult {
  readonly valid: boolean;
  readonly mismatches: readonly string[];
}

/**
 * Verifies that a gated G-code artifact's text, verification evidence hash, policy state,
 * and release bundle hash are intact and untampered (for downstream `#3711` approval gates).
 */
export function verifyGCodeReleaseBinding(
  artifact: CamGCodeReleaseArtifact,
): CamGCodeBindingCheckResult {
  const mismatches: string[] = [];
  const actualGcodeSha = computeExportSha256(artifact.gcode);
  if (actualGcodeSha !== artifact.gcodeSha256) {
    mismatches.push('gcodeSha256 does not match emitted G-code bytes');
  }
  if (artifact.evidenceReport.inputHashes.combinedHash !== artifact.evidenceSha256) {
    mismatches.push('evidenceSha256 does not match evidenceReport.inputHashes.combinedHash');
  }
  if (artifact.policyState === 'releasable') {
    if (artifact.notForProduction) {
      mismatches.push('releasable artifact cannot have notForProduction=true');
    }
    if (artifact.bypass) {
      mismatches.push('bypassed artifact cannot have policyState=releasable');
    }
    if (!artifact.verification.allPassed || !artifact.evidenceReport.gate.passed) {
      mismatches.push('releasable artifact requires all verification checks to PASS');
    }
  }
  const expectedBundleSha = computeReleaseBundleSha256({
    gateVersion: artifact.gateVersion,
    contractDoc: artifact.contractDoc,
    policyState: artifact.policyState,
    notForProduction: artifact.notForProduction,
    gcodeSha256: artifact.gcodeSha256,
    evidenceSha256: artifact.evidenceSha256,
    bypass: artifact.bypass,
  });
  if (expectedBundleSha !== artifact.releaseBundleSha256) {
    mismatches.push('releaseBundleSha256 does not match canonical artifact binding');
  }
  return { valid: mismatches.length === 0, mismatches };
}
