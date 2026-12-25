// #3741: Canonical Document-Feature-to-Toolpath Pipeline & Offset Robustness Guard.
// Connects recognized machining features (pocket, hole, slot, step, profile) from @barocss/cad-model
// into @barocss/cad-cae/cam toolpath generators, clearance/machine validation, and deterministic job outputs.

import { computeExportSha256 } from '@barocss/cad';
import {
  generateDrillToolpath,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  simulateCutZMap,
  validateCamToolpathClearance,
  type CamClearanceValidationResult,
  type CamCutParams,
  type CamCutSimulationResult,
  type CamFixtureBox,
  type CamToolHolderSpec,
  type CamToolSpec,
  type CamToolpath,
  type CamXY2D,
  type CamZMapSpec,
} from './cam-toolpath.js';
import {
  CamOperationError,
  generateHelixBoreToolpath,
  type CamOperationErrorCode,
} from './cam-operations-25d.js';
import {
  validateToolpathAgainstMachine,
  type CamMachineDefinition,
  type CamMachineValidationResult,
} from './machine-definition.js';

export const CAM_PIPELINE_JOB_SCHEMA = 'barocss-cam-job-v1' as const;

export type CamPipelineFeatureKind = 'pocket' | 'hole' | 'slot' | 'step' | 'profile';

export interface CamPipelineFeatureInput {
  readonly id: string;
  readonly kind: CamPipelineFeatureKind;
  readonly setup: string;
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** Closed 2D boundary contour in setup XY coordinates (required for pocket/profile/closed slot/step). */
  readonly contour?: readonly CamXY2D[];
  /** Hole center in setup XY coordinates (required for hole). */
  readonly center?: CamXY2D;
  /** Hole diameter in mm (required for hole). */
  readonly diameterMM?: number;
  /** Optional open-side flag for slots/steps without a closed machining boundary. */
  readonly openBoundary?: boolean;
}

export interface CamPipelineInput {
  readonly jobName?: string;
  readonly stock?: CamZMapSpec;
  readonly features: readonly CamPipelineFeatureInput[];
  readonly millTool: CamToolSpec;
  readonly drillTool?: CamToolSpec;
  readonly params: CamCutParams;
  readonly fixtures?: readonly CamFixtureBox[];
  readonly holder?: CamToolHolderSpec;
  readonly machine?: CamMachineDefinition;
  readonly simulateZMap?: boolean;
}

export interface CamPipelineOperationEntry {
  readonly index: number;
  readonly featureId: string;
  readonly featureKind: CamPipelineFeatureKind;
  readonly setup: string;
  readonly toolpath: CamToolpath;
  readonly clearance: CamClearanceValidationResult;
  readonly machineValidation?: CamMachineValidationResult;
  readonly simulation?: CamCutSimulationResult;
}

export interface CamPipelineSkippedFeature {
  readonly featureId: string;
  readonly featureKind: CamPipelineFeatureKind;
  readonly setup: string;
  readonly code: CamOperationErrorCode | 'UNSUPPORTED_OPEN_FEATURE' | 'MISSING_GEOMETRY';
  readonly reason: string;
}

export interface CamPipelineSetupGroup {
  readonly setup: string;
  readonly operationIndices: readonly number[];
  readonly skippedFeatureIds: readonly string[];
}

export interface CamPipelineValidationSummary {
  readonly ok: boolean;
  readonly allClearanceOk: boolean;
  readonly allMachineLimitsOk: boolean;
  readonly totalRapidCollisions: number;
  readonly totalGouges: number;
}

export interface CamPipelineJob {
  readonly schema: typeof CAM_PIPELINE_JOB_SCHEMA;
  readonly jobName: string;
  readonly canonicalEngine: '@barocss/cad-cae/cam';
  readonly setups: readonly CamPipelineSetupGroup[];
  readonly operations: readonly CamPipelineOperationEntry[];
  readonly skipped: readonly CamPipelineSkippedFeature[];
  readonly validation: CamPipelineValidationSummary;
  readonly jobHash: string;
}

export type SafeOffsetResult =
  | { readonly ok: true; readonly contourCCW: readonly CamXY2D[]; readonly areaMM2: number }
  | { readonly ok: false; readonly code: CamOperationErrorCode; readonly reason: string };

// ---- Offset Robustness Validation (#3741) ----

function signedArea2D(poly: readonly CamXY2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return 0.5 * a;
}

function segmentsProperlyIntersect(a0: CamXY2D, a1: CamXY2D, b0: CamXY2D, b1: CamXY2D): boolean {
  const dax = a1[0] - a0[0], day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-12) return false;
  const qpx = b0[0] - a0[0], qpy = b0[1] - a0[1];
  const t = (qpx * dby - qpy * dbx) / denom;
  const u = (qpx * day - qpy * dax) / denom;
  return t > 1e-7 && t < 1 - 1e-7 && u > 1e-7 && u < 1 - 1e-7;
}

/**
 * Validates a 2D closed polygon before inward/outward offset: rejects non-finite coordinates,
 * zero/degenerate area, self-intersecting (bowtie/figure-8) contours, and contours too narrow
 * for an inward tool-radius offset so invalid toolpaths are never silently emitted.
 */
export function validateContourForOffset(
  contour: readonly CamXY2D[],
  inwardOffsetMM: number,
): SafeOffsetResult {
  if (!Array.isArray(contour) || contour.length < 3) {
    return { ok: false, code: 'INVALID_GEOMETRY', reason: 'Contour must have at least 3 vertices' };
  }
  for (let i = 0; i < contour.length; i++) {
    if (!Number.isFinite(contour[i][0]) || !Number.isFinite(contour[i][1])) {
      return { ok: false, code: 'INVALID_GEOMETRY', reason: `Contour vertex #${i} has non-finite coordinates` };
    }
  }
  const n = contour.length;
  for (let i = 0; i < n; i++) {
    const a0 = contour[i], a1 = contour[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = contour[j], b1 = contour[(j + 1) % n];
      if (segmentsProperlyIntersect(a0, a1, b0, b1)) {
        return {
          ok: false,
          code: 'SELF_INTERSECTING_OFFSET',
          reason: `Contour is self-intersecting between edge ${i} and edge ${j}`,
        };
      }
    }
  }
  const area = signedArea2D(contour);
  if (Math.abs(area) <= 1e-6) {
    return { ok: false, code: 'INVALID_GEOMETRY', reason: 'Contour has zero or near-zero area' };
  }
  const ccw = area >= 0 ? [...contour] : [...contour].reverse();

  if (inwardOffsetMM > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of ccw) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX <= 2 * inwardOffsetMM + 1e-4 || spanY <= 2 * inwardOffsetMM + 1e-4) {
      return {
        ok: false,
        code: 'TOOL_TOO_LARGE',
        reason: `Contour span (${spanX.toFixed(2)}×${spanY.toFixed(2)} mm) cannot fit inward offset ${inwardOffsetMM.toFixed(2)} mm`,
      };
    }
  }

  return { ok: true, contourCCW: ccw, areaMM2: Math.abs(area) };
}

// ---- Single Pipeline Builder ----

/**
 * Converts recognized machining features into an ordered, validated, setup-grouped `CamPipelineJob`
 * using `@barocss/cad-cae/cam` as the single canonical toolpath engine (#3741).
 */
export function buildCamJobFromFeatures(input: CamPipelineInput): CamPipelineJob {
  const jobName = input.jobName ?? 'BAROCSS_CAM_JOB';
  const operations: CamPipelineOperationEntry[] = [];
  const skipped: CamPipelineSkippedFeature[] = [];
  const setupMap = new Map<string, { opIndices: number[]; skippedIds: string[] }>();

  const ensureSetup = (setup: string) => {
    let grp = setupMap.get(setup);
    if (!grp) {
      grp = { opIndices: [], skippedIds: [] };
      setupMap.set(setup, grp);
    }
    return grp;
  };

  const pushSkipped = (
    feat: CamPipelineFeatureInput,
    code: CamPipelineSkippedFeature['code'],
    reason: string,
  ) => {
    skipped.push({ featureId: feat.id, featureKind: feat.kind, setup: feat.setup, code, reason });
    ensureSetup(feat.setup).skippedIds.push(feat.id);
  };

  const pushOperation = (feat: CamPipelineFeatureInput, toolpath: CamToolpath) => {
    const clearance = validateCamToolpathClearance(toolpath, {
      fixtures: input.fixtures,
      holder: input.holder,
      stock: input.stock,
    });
    const machineValidation = input.machine
      ? validateToolpathAgainstMachine(toolpath, input.machine)
      : undefined;
    const simulation = input.simulateZMap && input.stock
      ? simulateCutZMap(toolpath, {
          ...input.stock,
          fixtures: input.fixtures ?? input.stock.fixtures,
          holder: input.holder ?? input.stock.holder,
        })
      : undefined;

    const index = operations.length;
    operations.push({
      index,
      featureId: feat.id,
      featureKind: feat.kind,
      setup: feat.setup,
      toolpath,
      clearance,
      machineValidation,
      simulation,
    });
    ensureSetup(feat.setup).opIndices.push(index);
  };

  const stockLeave = Math.max(0, input.params.stockToLeaveMM ?? 0);

  for (const feat of input.features) {
    try {
      if (feat.kind === 'pocket' || feat.kind === 'slot' || feat.kind === 'step') {
        if (feat.openBoundary || !feat.contour || feat.contour.length < 3) {
          pushSkipped(
            feat,
            feat.openBoundary ? 'UNSUPPORTED_OPEN_FEATURE' : 'MISSING_GEOMETRY',
            feat.openBoundary
              ? `${feat.kind} '${feat.id}' has an open boundary and requires explicit stock-extended containment`
              : `${feat.kind} '${feat.id}' is missing a closed 2D boundary contour`,
          );
          continue;
        }
        const check = validateContourForOffset(feat.contour, 0.5 * input.millTool.diameterMM + stockLeave);
        if (!check.ok) {
          pushSkipped(feat, check.code, check.reason);
          continue;
        }
        const tp = generatePocketToolpath2D(input.millTool, input.params, {
          boundary: check.contourCCW,
          topZMM: feat.topZMM,
          bottomZMM: feat.bottomZMM,
        });
        if (tp.moves.length === 0) {
          pushSkipped(feat, 'TOOL_TOO_LARGE', `Tool D${input.millTool.diameterMM} mm produced no valid inset loops for ${feat.kind} '${feat.id}'`);
          continue;
        }
        pushOperation(feat, tp);
      } else if (feat.kind === 'profile') {
        if (!feat.contour || feat.contour.length < 3) {
          pushSkipped(feat, 'MISSING_GEOMETRY', `profile '${feat.id}' is missing a closed 2D contour`);
          continue;
        }
        const check = validateContourForOffset(feat.contour, 0);
        if (!check.ok) {
          pushSkipped(feat, check.code, check.reason);
          continue;
        }
        const tp = generateProfileToolpath2D(input.millTool, input.params, {
          contour: check.contourCCW,
          topZMM: feat.topZMM,
          bottomZMM: feat.bottomZMM,
          side: 'outside',
        });
        if (tp.moves.length === 0) {
          pushSkipped(feat, 'INVALID_GEOMETRY', `profile '${feat.id}' produced empty toolpath`);
          continue;
        }
        pushOperation(feat, tp);
      } else if (feat.kind === 'hole') {
        if (!feat.center || !Number.isFinite(feat.diameterMM) || !(feat.diameterMM! > 0)) {
          pushSkipped(feat, 'MISSING_GEOMETRY', `hole '${feat.id}' is missing valid center or diameterMM`);
          continue;
        }
        const holeD = feat.diameterMM!;
        const drill = input.drillTool;
        if (drill && Math.abs(holeD - drill.diameterMM) <= 0.1) {
          const tp = generateDrillToolpath(drill, input.params, {
            holes: [feat.center],
            topZMM: feat.topZMM,
            bottomZMM: feat.bottomZMM,
          });
          pushOperation(feat, tp);
        } else if (holeD > input.millTool.diameterMM + 2 * stockLeave + 1e-3) {
          const tp = generateHelixBoreToolpath(input.millTool, input.params, {
            holes: [{ center: feat.center, diameterMM: holeD }],
            topZMM: feat.topZMM,
            bottomZMM: feat.bottomZMM,
          });
          pushOperation(feat, tp);
        } else if (!drill && input.millTool.kind === 'drill' && Math.abs(holeD - input.millTool.diameterMM) <= 0.1) {
          const tp = generateDrillToolpath(input.millTool, input.params, {
            holes: [feat.center],
            topZMM: feat.topZMM,
            bottomZMM: feat.bottomZMM,
          });
          pushOperation(feat, tp);
        } else {
          const radialClearanceMM = 0.5 * (holeD - input.millTool.diameterMM) - stockLeave;
          pushSkipped(
            feat,
            'TOOL_TOO_LARGE',
            `Hole '${feat.id}' diameter (${holeD} mm) has zero/insufficient radial clearance (${radialClearanceMM.toFixed(3)} mm) for ${input.millTool.kind} D${input.millTool.diameterMM} mm — helical entry impossible and full-width plunge overload risk; use a smaller endmill or matching drill`,
          );
        }
      }
    } catch (err) {
      if (err instanceof CamOperationError) {
        pushSkipped(feat, err.code, err.message);
      } else {
        pushSkipped(feat, 'INVALID_PARAMS', err instanceof Error ? err.message : String(err));
      }
    }
  }

  const setups: CamPipelineSetupGroup[] = [...setupMap.entries()].map(([setup, g]) => ({
    setup,
    operationIndices: g.opIndices,
    skippedFeatureIds: g.skippedIds,
  }));

  let allClearanceOk = true;
  let allMachineLimitsOk = true;
  let totalRapidCollisions = 0;
  let totalGouges = 0;

  for (const op of operations) {
    if (!op.clearance.ok) allClearanceOk = false;
    totalRapidCollisions += op.clearance.collisions.length;
    if (op.machineValidation && !op.machineValidation.ok) allMachineLimitsOk = false;
    if (op.simulation) {
      totalGouges += op.simulation.gougeCount;
    }
  }

  const canonicalHashPayload = JSON.stringify({
    schema: CAM_PIPELINE_JOB_SCHEMA,
    jobName,
    operations: operations.map(o => ({
      featureId: o.featureId,
      setup: o.setup,
      operation: o.toolpath.operation,
      moveCount: o.toolpath.moves.length,
      minZ: o.toolpath.stats.minZMM,
      maxZ: o.toolpath.stats.maxZMM,
    })),
    skipped: skipped.map(s => ({ featureId: s.featureId, code: s.code })),
  });
  const jobHash = computeExportSha256(canonicalHashPayload);

  return {
    schema: CAM_PIPELINE_JOB_SCHEMA,
    jobName,
    canonicalEngine: '@barocss/cad-cae/cam',
    setups,
    operations,
    skipped,
    validation: {
      ok: allClearanceOk && allMachineLimitsOk && totalGouges === 0,
      allClearanceOk,
      allMachineLimitsOk,
      totalRapidCollisions,
      totalGouges,
    },
    jobHash,
  };
}
