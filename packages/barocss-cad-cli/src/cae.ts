import { brepEnclosingBounds, tessellateBrep, type Brep } from '@barocss/cad';
import {
  DEFAULT_FEA_REFINEMENT_FACTOR,
  DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT,
  DEFAULT_THERMAL_REFINEMENT_FACTOR,
  distributeConsistentSurfaceLoad,
  runFeaMeshConvergenceSweep,
  runThermalMeshConvergenceSweep,
  type FeaMeshConvergenceReport,
  type ThermalMeshConvergenceReport,
} from '@barocss/cad-cae';
import {
  FEA_MATERIALS,
  renderFeaStressHeatmapSvg,
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  voxelizeBrepToHexFeaMesh,
  type FeaMaterialId,
  type FeaVec3,
} from '@barocss/cad-cae/fea';
import {
  THERMAL_MATERIALS,
  solveThermalConduction3D,
  type ThermalBoundaryFace,
  type ThermalFaceBoundaryCondition,
  type ThermalHeatSourceBox,
  type ThermalMaterialId,
  type ThermalVec3,
} from '@barocss/cad-cae/thermal';
import {
  analyzePcbComponentsThermal,
  validatePcbComponentThermalSpec,
  type PcbThermalHeatSource,
  type PcbThermalModelKind,
  type PcbUninspectedComponent,
} from '@barocss/cad-model/analysis/pcbThermal';
import type { KicadPcbThermalProvenance } from '@barocss/cad-model/doc/kicadPcbTypes';
import {
  analyzeToleranceStackUp1D,
  type ToleranceContributor1D,
  type ToleranceSpecLimits,
} from '@barocss/cad-cae/tolerance';
import { analyzeMoldParting } from '@barocss/cad-cae/mold';
import { analyzeCncMachinability, analyzeWallThicknessField } from '@barocss/cad-cae/geometry-cam';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { EvidenceReport } from '@barocss/cad';
import {
  buildAnalysisEvidenceReport,
  DEFAULT_MESH_CONVERGENCE_POLICY,
  type MeshConvergencePolicy,
} from './analysisEvidence.ts';
import { CliRefusalError, roundNum, toCliRefusal } from './refusal.ts';

export type AxisFaceId = '-x' | '+x' | '-y' | '+y' | '-z' | '+z';

const AXIS_FACE_SPEC: Readonly<Record<AxisFaceId, { readonly axis: 0 | 1 | 2; readonly side: 'min' | 'max'; readonly normal: FeaVec3 }>> = Object.freeze({
  '-x': Object.freeze({ axis: 0, side: 'min', normal: Object.freeze([-1, 0, 0] as const) }),
  '+x': Object.freeze({ axis: 0, side: 'max', normal: Object.freeze([1, 0, 0] as const) }),
  '-y': Object.freeze({ axis: 1, side: 'min', normal: Object.freeze([0, -1, 0] as const) }),
  '+y': Object.freeze({ axis: 1, side: 'max', normal: Object.freeze([0, 1, 0] as const) }),
  '-z': Object.freeze({ axis: 2, side: 'min', normal: Object.freeze([0, 0, -1] as const) }),
  '+z': Object.freeze({ axis: 2, side: 'max', normal: Object.freeze([0, 0, 1] as const) }),
});

function pickSolidBody(doc: StudioDoc, bodyKey?: string): { readonly bodyKey: string; readonly label: string; readonly brep: Brep } {
  const evaluated = evaluateDoc(doc, 0, 8, false);
  if (!evaluated.ok) {
    throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
  }
  const solids: { readonly bodyKey: string; readonly label: string; readonly brep: Brep }[] = [];
  if (doc.nodes.length > 0) {
    const snap = snapshotOf(doc);
    snap.outputs.forEach((output, i) => {
      if (!output.brep) return;
      const body: BodyResult | undefined = evaluated.bodies[i];
      const key = body?.key ?? output.id;
      const label = key;
      solids.push({ bodyKey: key, label, brep: output.brep });
    });
  }
  if (solids.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: 'There is no evaluated solid B-rep body in the document to analyze.',
    });
  }
  if (bodyKey) {
    const found = solids.find(b => b.bodyKey === bodyKey || b.label === bodyKey);
    if (!found) {
      throw new CliRefusalError({
        code: 'UNKNOWN_BODY',
        message: `Body "${bodyKey}" was not found among solid bodies (${solids.map(s => s.bodyKey).join(', ')}).`,
      });
    }
    return found;
  }
  return solids[0];
}

function resolveAxisFace(face: string | undefined, fallback: AxisFaceId): AxisFaceId {
  if (face === undefined) return fallback;
  if (typeof face !== 'string') {
    throw new CliRefusalError({
      code: 'INVALID_FACE_SIDE',
      message: `Invalid axis face "${String(face)}". Expected one of: -x, +x, -y, +y, -z, +z.`,
    });
  }
  const norm = face.trim().toLowerCase();
  if (Object.hasOwn(AXIS_FACE_SPEC, norm)) return norm as AxisFaceId;
  throw new CliRefusalError({
    code: 'INVALID_FACE_SIDE',
    message: `Invalid axis face "${face}". Expected one of: -x, +x, -y, +y, -z, +z.`,
  });
}

function resolveFeaMaterial(material: unknown): FeaMaterialId {
  if (material === undefined) return 'aluminum-6061';
  if (typeof material === 'string' && Object.hasOwn(FEA_MATERIALS, material)) {
    return material as FeaMaterialId;
  }
  throw new CliRefusalError({
    code: 'INVALID_MATERIAL',
    message: `Unknown FEA material "${String(material)}". Valid presets: ${Object.keys(FEA_MATERIALS).join(', ')}.`,
  });
}

function resolveThermalMaterial(material: unknown): ThermalMaterialId {
  if (material === undefined) return 'aluminum-6061';
  if (typeof material === 'string' && Object.hasOwn(THERMAL_MATERIALS, material)) {
    return material as ThermalMaterialId;
  }
  throw new CliRefusalError({
    code: 'INVALID_MATERIAL',
    message: `Unknown thermal material "${String(material)}". Valid presets: ${Object.keys(THERMAL_MATERIALS).join(', ')}.`,
  });
}

function validateFiniteVec3(vec: unknown, fieldName: string, code: string): readonly [number, number, number] {
  if (
    !Array.isArray(vec)
    || vec.length !== 3
    || typeof vec[0] !== 'number'
    || typeof vec[1] !== 'number'
    || typeof vec[2] !== 'number'
    || !Number.isFinite(vec[0])
    || !Number.isFinite(vec[1])
    || !Number.isFinite(vec[2])
  ) {
    throw new CliRefusalError({
      code,
      message: `Invalid ${fieldName}. Expected a 3-element array of finite numbers [x, y, z].`,
    });
  }
  return [vec[0], vec[1], vec[2]];
}

function planeOriginForBounds(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  face: AxisFaceId,
): FeaVec3 {
  const spec = AXIS_FACE_SPEC[face];
  const mid: [number, number, number] = [
    0.5 * (min[0] + max[0]),
    0.5 * (min[1] + max[1]),
    0.5 * (min[2] + max[2]),
  ];
  mid[spec.axis] = spec.side === 'min' ? min[spec.axis] : max[spec.axis];
  return mid;
}

// ---- 1. Structural FEA (`analyze_fea`) ----

export interface AnalyzeFeaInput {
  readonly body?: string;
  readonly material?: FeaMaterialId;
  readonly voxelSizeMM?: number;
  readonly fixedFace?: AxisFaceId;
  readonly loadFace?: AxisFaceId;
  readonly loadForceN?: readonly [number, number, number];
  readonly gravityMPerS2?: readonly [number, number, number];
  readonly targetSafetyFactor?: number;
  readonly includeHeatmapSvg?: boolean;
  /** Run mesh refinement sweep to measure discretization error across voxel resolutions (#3729). */
  readonly checkConvergence?: boolean;
  /** Relative change threshold (%) above which mesh is marked unconverged (default: 5). */
  readonly convergenceThresholdPct?: number;
  /** Voxel size multiplier per refinement level in [0.35, 0.95] (default: 0.7). */
  readonly refinementFactor?: number;
  /** Number of resolution levels to evaluate (2 = direct comparison, 3 = includes Richardson extrapolation; default: 2). */
  readonly levels?: 2 | 3;
}

export type FeaSafetyStatus = 'pass' | 'fail' | 'unconverged';

export interface AnalyzeFeaReport {
  readonly schema: 'barocss-cae-fea';
  readonly version: 1;
  readonly ok: true;
  readonly bodyKey: string;
  readonly material: string;
  readonly voxelSizeMM: number;
  readonly elementCount: number;
  readonly nodeCount: number;
  readonly dofCount: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly relativeResidual: number;
  readonly maxVonMisesMPa: number;
  readonly yieldStrengthMPa: number;
  readonly minSafetyFactor: number;
  readonly targetSafetyFactor: number;
  readonly maxDisplacementMM: number;
  readonly strainEnergyNMM: number;
  readonly fixedFace: AxisFaceId;
  readonly loadFace: AxisFaceId;
  readonly totalAppliedForceN: readonly [number, number, number];
  readonly safetyStatus: FeaSafetyStatus;
  readonly passed: boolean;
  readonly meshConverged?: boolean;
  readonly recommendedVoxelSizeMM?: number | null;
  readonly warnings?: readonly string[];
  readonly meshConvergence?: FeaMeshConvergenceReport;
  readonly meshConvergencePolicy?: MeshConvergencePolicy;
  readonly evidence?: EvidenceReport;
  readonly heatmapSvg?: string;
}

export function analyzeFeaForDoc(doc: StudioDoc, input: AnalyzeFeaInput = {}): AnalyzeFeaReport {
  const materialId = resolveFeaMaterial(input.material);
  const fixedFace = resolveAxisFace(input.fixedFace, '-x');
  const loadFace = resolveAxisFace(input.loadFace, '+x');
  const forceVec: readonly [number, number, number] = input.loadForceN !== undefined
    ? validateFiniteVec3(input.loadForceN, 'loadForceN', 'INVALID_FEA_INPUT')
    : [0, 0, -100];
  const gravityVec: readonly [number, number, number] | undefined = input.gravityMPerS2 !== undefined
    ? validateFiniteVec3(input.gravityMPerS2, 'gravityMPerS2', 'INVALID_FEA_INPUT')
    : undefined;
  const hasNonZeroForce = Math.hypot(forceVec[0], forceVec[1], forceVec[2]) > 0;
  const hasGravity = gravityVec !== undefined && Math.hypot(gravityVec[0], gravityVec[1], gravityVec[2]) > 0;
  if (!hasNonZeroForce && !hasGravity) {
    throw new CliRefusalError({
      code: 'ZERO_LOAD',
      message: 'FEA requires a non-zero applied load (loadForceN) or non-zero gravity (gravityMPerS2).',
    });
  }
  if (fixedFace === loadFace && (hasNonZeroForce || input.loadFace !== undefined)) {
    throw new CliRefusalError({
      code: 'INVALID_BOUNDARY_CONDITION',
      message: `fixedFace and loadFace cannot be the same face ("${fixedFace}"); applied load would act solely on constrained DOFs.`,
    });
  }
  if (
    input.voxelSizeMM !== undefined
    && (typeof input.voxelSizeMM !== 'number' || !Number.isFinite(input.voxelSizeMM) || !(input.voxelSizeMM > 0.1))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_VOXEL_SIZE',
      message: `Invalid voxelSizeMM "${String(input.voxelSizeMM)}". Expected a finite number > 0.1 mm.`,
    });
  }
  if (
    input.targetSafetyFactor !== undefined
    && (typeof input.targetSafetyFactor !== 'number' || !Number.isFinite(input.targetSafetyFactor) || !(input.targetSafetyFactor > 0))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_TARGET_SAFETY_FACTOR',
      message: `Invalid targetSafetyFactor "${String(input.targetSafetyFactor)}". Expected a finite number > 0.`,
    });
  }
  const targetSafetyFactor = input.targetSafetyFactor ?? 1.5;
  const checkConvergence = input.checkConvergence === true;
  if (input.checkConvergence !== undefined && typeof input.checkConvergence !== 'boolean') {
    throw new CliRefusalError({
      code: 'INVALID_FEA_CONVERGENCE_OPTIONS',
      message: 'checkConvergence must be a boolean.',
    });
  }
  const convergenceThresholdPct = input.convergenceThresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  if (
    input.convergenceThresholdPct !== undefined
    && (typeof input.convergenceThresholdPct !== 'number' || !Number.isFinite(input.convergenceThresholdPct) || input.convergenceThresholdPct <= 0 || input.convergenceThresholdPct > 100)
  ) {
    throw new CliRefusalError({
      code: 'INVALID_FEA_CONVERGENCE_OPTIONS',
      message: `Invalid convergenceThresholdPct "${String(input.convergenceThresholdPct)}". Expected a finite number in (0, 100].`,
    });
  }
  const refinementFactor = input.refinementFactor ?? DEFAULT_FEA_REFINEMENT_FACTOR;
  if (
    input.refinementFactor !== undefined
    && (typeof input.refinementFactor !== 'number' || !Number.isFinite(input.refinementFactor) || input.refinementFactor < 0.35 || input.refinementFactor > 0.95)
  ) {
    throw new CliRefusalError({
      code: 'INVALID_FEA_CONVERGENCE_OPTIONS',
      message: `Invalid refinementFactor "${String(input.refinementFactor)}". Expected a finite number in [0.35, 0.95].`,
    });
  }
  const levels: 2 | 3 = input.levels ?? 2;
  if (input.levels !== undefined && input.levels !== 2 && input.levels !== 3) {
    throw new CliRefusalError({
      code: 'INVALID_FEA_CONVERGENCE_OPTIONS',
      message: `Invalid levels "${String(input.levels)}". Expected 2 or 3.`,
    });
  }

  const { bodyKey, label, brep } = pickSolidBody(doc, input.body);
  const matSpec = FEA_MATERIALS[materialId];
  const bounds = brepEnclosingBounds(brep);
  const spanX = bounds.max[0] - bounds.min[0];
  const spanY = bounds.max[1] - bounds.min[1];
  const spanZ = bounds.max[2] - bounds.min[2];
  const maxSpan = Math.max(spanX, spanY, spanZ, 1);
  const minSpan = Math.max(Math.min(spanX, spanY, spanZ), 0.5);
  const autoVoxel = Math.max(minSpan / 3, maxSpan / 8, 0.5);
  const voxelSizeMM = input.voxelSizeMM !== undefined ? input.voxelSizeMM : roundNum(autoVoxel, 3);

  const voxelized = voxelizeBrepToHexFeaMesh(brep, voxelSizeMM);
  const mesh = voxelized.mesh;

  const fixedSpec = AXIS_FACE_SPEC[fixedFace];
  const loadSpec = AXIS_FACE_SPEC[loadFace];
  const planeTolForNormal = (normal: readonly [number, number, number]): number => {
    const nLen = Math.hypot(normal[0], normal[1], normal[2]);
    const normalSpacing = nLen > 1e-12
      ? Math.hypot(
          (normal[0] / nLen) * voxelized.voxelSizeMM[0],
          (normal[1] / nLen) * voxelized.voxelSizeMM[1],
          (normal[2] / nLen) * voxelized.voxelSizeMM[2],
        )
      : Math.min(voxelized.voxelSizeMM[0], voxelized.voxelSizeMM[1], voxelized.voxelSizeMM[2]);
    return Math.max(1e-6, Math.min(voxelSizeMM, normalSpacing) * 0.45);
  };
  const fixedNodes = selectFeaNodesOnPlane(
    mesh,
    planeOriginForBounds(voxelized.boundsMM[0], voxelized.boundsMM[1], fixedFace),
    fixedSpec.normal,
    planeTolForNormal(fixedSpec.normal),
  );
  if (fixedNodes.length === 0) {
    throw new CliRefusalError({
      code: 'FEA_NO_FIXED_NODES',
      message: `No FEA mesh nodes found on fixedFace "${fixedFace}". Try a finer voxelSizeMM.`,
    });
  }
  const loadNodes = selectFeaNodesOnPlane(
    mesh,
    planeOriginForBounds(voxelized.boundsMM[0], voxelized.boundsMM[1], loadFace),
    loadSpec.normal,
    planeTolForNormal(loadSpec.normal),
  );
  if (loadNodes.length === 0 && (hasNonZeroForce || !hasGravity)) {
    throw new CliRefusalError({
      code: 'FEA_NO_LOAD_NODES',
      message: `No FEA mesh nodes found on loadFace "${loadFace}". Try a finer voxelSizeMM or check the load face side.`,
    });
  }
  if (hasNonZeroForce && !hasGravity) {
    const fixedNodeSet = new Set(fixedNodes);
    const hasFreeLoadNode = loadNodes.some(nodeIndex => !fixedNodeSet.has(nodeIndex));
    if (!hasFreeLoadNode) {
      throw new CliRefusalError({
        code: 'INVALID_BOUNDARY_CONDITION',
        message: `All ${loadNodes.length} loadFace ("${loadFace}") nodes are constrained by fixedFace ("${fixedFace}"). Use a finer voxelSizeMM or distinct non-overlapping faces.`,
      });
    }
  }
  const loads = distributeConsistentSurfaceLoad(mesh, loadNodes, forceVec);

  const solved = solveStructuralFea3D({
    mesh,
    material: materialId,
    constraints: fixedNodes.map(nodeIndex => ({ nodeIndex })),
    loads,
    ...(gravityVec ? { gravityMPerS2: gravityVec } : {}),
    formulation: 'sri',
  });

  if (
    solved.converged
    && solved.maxVonMisesMPa === 0
    && solved.maxDisplacementMM === 0
    && solved.strainEnergyNMM === 0
  ) {
    throw new CliRefusalError({
      code: 'ZERO_LOAD',
      message: 'Effective load on unconstrained FEA DOFs is zero (zero displacement and stress response); check loadForceN, gravityMPerS2, and boundary faces.',
    });
  }
  const resolvedMinSafetyFactor = Number.isFinite(solved.minSafetyFactor)
    ? solved.minSafetyFactor
    : solved.maxVonMisesMPa > 0
      ? matSpec.yieldStrengthMPa / solved.maxVonMisesMPa
      : Number.NaN;
  if (solved.converged && !Number.isFinite(resolvedMinSafetyFactor)) {
    throw new CliRefusalError({
      code: 'ZERO_LOAD',
      message: 'Computed von Mises stress is numerically zero; safety factor is undefined under near-zero effective load.',
    });
  }

  let meshConvergence: FeaMeshConvergenceReport | undefined;
  if (checkConvergence) {
    try {
      meshConvergence = runFeaMeshConvergenceSweep({
        brep,
        material: materialId,
        baselineVoxelSizeMM: voxelSizeMM,
        fixedFaceNormal: fixedSpec.normal,
        fixedPlaneOriginOf: b => planeOriginForBounds(b[0], b[1], fixedFace),
        loadFaceNormal: loadSpec.normal,
        loadPlaneOriginOf: b => planeOriginForBounds(b[0], b[1], loadFace),
        loadForceN: forceVec,
        ...(gravityVec ? { gravityMPerS2: gravityVec } : {}),
        baselineSolve: {
          elementCount: mesh.elementCount,
          nodeCount: mesh.nodeCount,
          solved,
          effectiveVoxelSizeMM: Math.min(...voxelized.voxelSizeMM),
        },
        convergenceThresholdPct,
        refinementFactor,
        levels,
      });
    } catch (err) {
      throw new CliRefusalError({
        code: 'FEA_CONVERGENCE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let safetyStatus: FeaSafetyStatus;
  if (!solved.converged) {
    safetyStatus = 'unconverged';
  } else if (meshConvergence && !meshConvergence.meshConverged) {
    safetyStatus = 'unconverged';
  } else {
    const worstFoS = meshConvergence
      ? Math.min(resolvedMinSafetyFactor, ...meshConvergence.levels.map(l => l.minSafetyFactor))
      : resolvedMinSafetyFactor;
    safetyStatus = worstFoS >= targetSafetyFactor ? 'pass' : 'fail';
  }
  const passed = safetyStatus === 'pass';
  const finiteMinSafetyFactor = Number.isFinite(resolvedMinSafetyFactor)
    ? roundNum(resolvedMinSafetyFactor, 4)
    : 0;

  return {
    schema: 'barocss-cae-fea',
    version: 1,
    ok: true,
    bodyKey,
    material: materialId,
    voxelSizeMM: roundNum(voxelSizeMM, 4),
    elementCount: mesh.elementCount,
    nodeCount: mesh.nodeCount,
    dofCount: solved.dofCount,
    converged: solved.converged,
    iterations: solved.iterations,
    relativeResidual: roundNum(solved.relativeResidual, 10),
    maxVonMisesMPa: roundNum(solved.maxVonMisesMPa, 4),
    yieldStrengthMPa: matSpec.yieldStrengthMPa,
    minSafetyFactor: finiteMinSafetyFactor,
    targetSafetyFactor: roundNum(targetSafetyFactor, 4),
    maxDisplacementMM: roundNum(solved.maxDisplacementMM, 6),
    strainEnergyNMM: roundNum(solved.strainEnergyNMM, 6),
    fixedFace,
    loadFace,
    totalAppliedForceN: [
      roundNum(solved.totalAppliedForceN[0], 4),
      roundNum(solved.totalAppliedForceN[1], 4),
      roundNum(solved.totalAppliedForceN[2], 4),
    ],
    safetyStatus,
    passed,
    ...(meshConvergence
      ? {
          meshConverged: meshConvergence.meshConverged,
          recommendedVoxelSizeMM: meshConvergence.recommendedVoxelSizeMM,
          warnings: meshConvergence.warnings,
          meshConvergence,
        }
      : {}),
    meshConvergencePolicy: DEFAULT_MESH_CONVERGENCE_POLICY,
    evidence: buildAnalysisEvidenceReport({
      kind: 'fea',
      passed,
      status: safetyStatus === 'pass' ? 'PASS' : safetyStatus === 'fail' ? 'FAIL' : 'NOT_RUN',
      gap: safetyStatus === 'unconverged' ? 'cannot_measure' : undefined,
      reason: safetyStatus === 'unconverged' ? 'Mesh refinement sweep did not converge.' : undefined,
      observation: Number.isFinite(resolvedMinSafetyFactor)
        ? {
            metric: 'min_safety_factor',
            observed: finiteMinSafetyFactor,
            expected: roundNum(targetSafetyFactor, 4),
          }
        : undefined,
      doc,
      convergenceSweepRun: !!meshConvergence,
      meshConverged: meshConvergence?.meshConverged,
      convergenceThresholdPct,
    }),
    ...(input.includeHeatmapSvg ? { heatmapSvg: renderFeaStressHeatmapSvg(mesh, solved, { title: `${label} von Mises Stress` }) } : {}),
  };
}

// ---- 2. Thermal Conduction (`analyze_thermal`) ----

export interface AnalyzeThermalInput {
  readonly body?: string;
  readonly material?: ThermalMaterialId;
  readonly resolution?: readonly [number, number, number];
  readonly mode?: 'steady' | 'transient';
  readonly boundaries?: Readonly<Partial<Record<ThermalBoundaryFace | AxisFaceId, ThermalFaceBoundaryCondition>>>;
  readonly volumetricHeatWPerM3?: number;
  readonly initialTempC?: number;
  /** Optional ambient temperature in deg C for PCB component junction-temperature evaluation. */
  readonly ambientTempC?: number;
  /** Auto-place declared PCB component heat sources into the 3D thermal solve when `doc.pcb` has thermal declarations (default: true). */
  readonly includePcbHeatSources?: boolean;
  readonly durationSec?: number;
  readonly maxAllowedTempC?: number;
  /** Run grid refinement sweep to check max-temperature discretization error (#3729). */
  readonly checkConvergence?: boolean;
  /** Relative change threshold (%) above which thermal grid is marked unconverged (default: 5). */
  readonly convergenceThresholdPct?: number;
  /** Grid resolution multiplier per refinement level in [1.1, 3.0] (default: 1.5). */
  readonly refinementFactor?: number;
  /** Number of resolution levels to evaluate (2 = direct comparison, 3 = includes Richardson extrapolation; default: 2). */
  readonly levels?: 2 | 3;
}

export type ThermalCheckStatus = 'pass' | 'fail' | 'unconverged';

export type PcbHeatSourcePlacementKind = 'volume' | 'surface-top' | 'surface-bottom' | 'outside-domain' | 'zero-power' | 'disabled';

export interface AnalyzeThermalPcbComponentEntry {
  readonly id: string;
  readonly refdes: string;
  readonly powerW: number;
  readonly rThermalCPerW: number;
  readonly thermalModel: PcbThermalModelKind;
  readonly estimatedJunctionTempC: number;
  readonly maxJunctionTempC: number;
  readonly marginC: number;
  readonly pass: boolean;
  readonly status: 'pass' | 'fail';
  /** Declaration provenance (`manual`, `datasheet`, or `estimated`) preserved verbatim. */
  readonly source: KicadPcbThermalProvenance;
  /** True when the declaration relies on estimated values rather than confirmed datasheet/manual measurements. */
  readonly isEstimated: boolean;
  readonly sourceNote?: string;
  readonly heatSourcePlaced: boolean;
  readonly placementKind: PcbHeatSourcePlacementKind;
  readonly heatSource?: {
    readonly centerMM: readonly [number, number, number];
    readonly minMM: readonly [number, number, number];
    readonly maxMM: readonly [number, number, number];
    readonly powerW: number;
    readonly source: KicadPcbThermalProvenance;
    readonly sourceNote?: string;
  };
}

export interface AnalyzeThermalPcbReport {
  readonly heatSourcesIncluded: boolean;
  readonly ambientTempC: number;
  readonly totalPowerW: number;
  readonly placedPowerW: number;
  readonly components: readonly AnalyzeThermalPcbComponentEntry[];
  readonly uninspected: readonly PcbUninspectedComponent[];
  readonly provenanceSummary: {
    readonly datasheetCount: number;
    readonly manualCount: number;
    readonly estimatedCount: number;
    readonly hasEstimatedValues: boolean;
  };
  readonly summary: {
    readonly totalComponents: number;
    readonly declaredCount: number;
    readonly heatSourceCount: number;
    readonly placedHeatSourceCount: number;
    readonly unplacedHeatSourceCount: number;
    readonly zeroPowerCount: number;
    readonly uninspectedCount: number;
    readonly failingCount: number;
    readonly peakJunctionTempC: number | null;
    readonly minMarginC: number | null;
    readonly ok: boolean;
    readonly complete: boolean;
  };
}

export interface AnalyzeThermalReport {
  readonly schema: 'barocss-cae-thermal';
  readonly version: 1;
  readonly ok: true;
  readonly bodyKey: string;
  readonly material: string;
  readonly mode: 'steady' | 'transient';
  readonly resolution: readonly [number, number, number];
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidualC: number;
  readonly simulatedTimeSec: number;
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly meanTempC: number;
  readonly deltaTempC: number;
  readonly maxHeatFluxWPerM2: number;
  readonly totalHeatGenerationW: number;
  readonly maxAllowedTempC: number | null;
  readonly thermalStatus: ThermalCheckStatus;
  readonly passed: boolean;
  readonly meshConverged?: boolean;
  readonly recommendedResolution?: readonly [number, number, number] | null;
  readonly warnings?: readonly string[];
  readonly meshConvergence?: ThermalMeshConvergenceReport;
  readonly meshConvergencePolicy?: MeshConvergencePolicy;
  readonly pcbThermal?: AnalyzeThermalPcbReport;
  readonly evidence?: EvidenceReport;
}

const THERMAL_FACE_ALIASES: Readonly<Record<string, ThermalBoundaryFace>> = Object.freeze({
  '-x': 'minX',
  '+x': 'maxX',
  '-y': 'minY',
  '+y': 'maxY',
  '-z': 'minZ',
  '+z': 'maxZ',
  minX: 'minX',
  maxX: 'maxX',
  minY: 'minY',
  maxY: 'maxY',
  minZ: 'minZ',
  maxZ: 'maxZ',
});

const DEFAULT_THERMAL_BOUNDARIES: Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>> = Object.freeze({
  minX: Object.freeze({ kind: 'fixed-temp', tempC: 25 }),
  maxX: Object.freeze({ kind: 'heat-flux', fluxWPerM2: 5000 }),
});

function buildPassivePcbCoolingBoundaries(
  ambientTempC: number,
): Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>> {
  const conv: ThermalFaceBoundaryCondition = { kind: 'convection', hWPerM2K: 10, ambientTempC };
  return {
    minX: conv,
    maxX: conv,
    minY: conv,
    maxY: conv,
    minZ: conv,
    maxZ: conv,
  };
}

function inferAmbientTempC(
  input: AnalyzeThermalInput,
  explicitBoundaries?: Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>>,
): number {
  if (input.ambientTempC !== undefined) return input.ambientTempC;
  if (explicitBoundaries) {
    const convTemps: number[] = [];
    const fixedTemps: number[] = [];
    for (const bc of Object.values(explicitBoundaries)) {
      if (!bc) continue;
      // Ignore hWPerM2K <= 0 convection BCs (physically insulated: zero heat exchange).
      if (bc.kind === 'convection' && bc.hWPerM2K > 0) convTemps.push(bc.ambientTempC);
      else if (bc.kind === 'fixed-temp') fixedTemps.push(bc.tempC);
    }
    if (convTemps.length > 0) return Math.min(...convTemps);
    if (fixedTemps.length > 0) return Math.min(...fixedTemps);
  }
  if (input.initialTempC !== undefined) return input.initialTempC;
  return 25;
}

function mapPcbHeatSourceToDomain(
  hs: PcbThermalHeatSource,
  boundsMM: readonly [ThermalVec3, ThermalVec3],
  resolution: readonly [number, number, number],
): { readonly placed: true; readonly kind: 'volume' | 'surface-top' | 'surface-bottom'; readonly box: ThermalHeatSourceBox } | { readonly placed: false; readonly kind: 'outside-domain' } {
  const [bMin, bMax] = boundsMM;
  const ox0 = Math.max(bMin[0], hs.minMM[0]);
  const ox1 = Math.min(bMax[0], hs.maxMM[0]);
  const oy0 = Math.max(bMin[1], hs.minMM[1]);
  const oy1 = Math.min(bMax[1], hs.maxMM[1]);
  if (ox1 <= ox0 + 1e-9 || oy1 <= oy0 + 1e-9) {
    return { placed: false, kind: 'outside-domain' };
  }

  const oz0 = Math.max(bMin[2], hs.minMM[2]);
  const oz1 = Math.min(bMax[2], hs.maxMM[2]);
  if (oz1 > oz0 + 1e-9) {
    return {
      placed: true,
      kind: 'volume',
      box: {
        boundsMM: [[ox0, oy0, oz0], [ox1, oy1, oz1]],
        powerW: hs.powerW,
      },
    };
  }

  const lz = bMax[2] - bMin[2];
  const contactTol = Math.max(1.0, lz * 0.5);
  const layerH = Math.min(lz / Math.max(1, resolution[2]), lz * 0.25);

  if (Math.abs(hs.minMM[2] - bMax[2]) <= contactTol) {
    const zLo = Math.max(bMin[2], bMax[2] - layerH);
    const zHi = bMax[2];
    if (zHi > zLo + 1e-9) {
      return {
        placed: true,
        kind: 'surface-top',
        box: {
          boundsMM: [[ox0, oy0, zLo], [ox1, oy1, zHi]],
          powerW: hs.powerW,
        },
      };
    }
  }
  if (Math.abs(hs.maxMM[2] - bMin[2]) <= contactTol) {
    const zLo = bMin[2];
    const zHi = Math.min(bMax[2], bMin[2] + layerH);
    if (zHi > zLo + 1e-9) {
      return {
        placed: true,
        kind: 'surface-bottom',
        box: {
          boundsMM: [[ox0, oy0, zLo], [ox1, oy1, zHi]],
          powerW: hs.powerW,
        },
      };
    }
  }
  return { placed: false, kind: 'outside-domain' };
}

function normalizeThermalBoundaries(
  raw?: Readonly<Record<string, unknown>>,
): Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>> {
  if (raw === undefined) return DEFAULT_THERMAL_BOUNDARIES;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_BOUNDARIES',
      message: 'Thermal boundaries must be an object mapping face names to boundary conditions.',
    });
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_BOUNDARIES',
      message: 'Thermal boundaries object must contain at least one valid face boundary condition (or omit boundaries to use defaults).',
    });
  }
  const out: Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>> = {};
  for (const [key, val] of entries) {
    if (!Object.hasOwn(THERMAL_FACE_ALIASES, key)) {
      throw new CliRefusalError({
        code: 'INVALID_THERMAL_BOUNDARIES',
        message: `Unknown thermal boundary face "${key}". Expected one of: -x, +x, -y, +y, -z, +z, minX, maxX, minY, maxY, minZ, maxZ.`,
      });
    }
    const face = THERMAL_FACE_ALIASES[key];
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      throw new CliRefusalError({
        code: 'INVALID_THERMAL_BOUNDARIES',
        message: `Thermal boundary condition for face "${key}" must be an object.`,
      });
    }
    const bc = val as Record<string, unknown>;
    if (bc.kind === 'fixed' || bc.kind === 'fixed-temp') {
      if (typeof bc.tempC !== 'number' || !Number.isFinite(bc.tempC)) {
        throw new CliRefusalError({
          code: 'INVALID_THERMAL_BOUNDARIES',
          message: `Thermal boundary "${key}" (${bc.kind}) requires a finite numeric tempC.`,
        });
      }
      out[face] = { kind: 'fixed-temp', tempC: bc.tempC };
    } else if (bc.kind === 'heat-flux') {
      if (typeof bc.fluxWPerM2 !== 'number' || !Number.isFinite(bc.fluxWPerM2)) {
        throw new CliRefusalError({
          code: 'INVALID_THERMAL_BOUNDARIES',
          message: `Thermal boundary "${key}" (heat-flux) requires a finite numeric fluxWPerM2.`,
        });
      }
      out[face] = { kind: 'heat-flux', fluxWPerM2: bc.fluxWPerM2 };
    } else if (bc.kind === 'convection') {
      if (
        typeof bc.hWPerM2K !== 'number'
        || !Number.isFinite(bc.hWPerM2K)
        || bc.hWPerM2K < 0
        || typeof bc.ambientTempC !== 'number'
        || !Number.isFinite(bc.ambientTempC)
      ) {
        throw new CliRefusalError({
          code: 'INVALID_THERMAL_BOUNDARIES',
          message: `Thermal boundary "${key}" (convection) requires finite numeric hWPerM2K (>= 0) and ambientTempC.`,
        });
      }
      out[face] = { kind: 'convection', hWPerM2K: bc.hWPerM2K, ambientTempC: bc.ambientTempC };
    } else if (bc.kind === 'insulated') {
      out[face] = { kind: 'insulated' };
    } else {
      throw new CliRefusalError({
        code: 'INVALID_THERMAL_BOUNDARIES',
        message: `Unknown thermal boundary kind "${String(bc.kind)}" on face "${key}". Expected one of: fixed, fixed-temp, heat-flux, convection, insulated.`,
      });
    }
  }
  return out;
}

export function analyzeThermalForDoc(doc: StudioDoc, input: AnalyzeThermalInput = {}): AnalyzeThermalReport {
  const materialId = resolveThermalMaterial(input.material);
  if (input.mode !== undefined && input.mode !== 'steady' && input.mode !== 'transient') {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid thermal mode "${String(input.mode)}". Expected "steady" or "transient".`,
    });
  }
  let resolution: readonly [number, number, number] = [10, 8, 8];
  if (input.resolution !== undefined) {
    const res = input.resolution;
    if (
      !Array.isArray(res)
      || res.length !== 3
      || !res.every(v => typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= 2 && v <= 32)
    ) {
      throw new CliRefusalError({
        code: 'INVALID_THERMAL_RESOLUTION',
        message: `Invalid thermal resolution. Expected a 3-element array of finite integers in [2, 32].`,
      });
    }
    resolution = [res[0], res[1], res[2]];
  }
  if (
    input.volumetricHeatWPerM3 !== undefined
    && (typeof input.volumetricHeatWPerM3 !== 'number' || !Number.isFinite(input.volumetricHeatWPerM3))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid volumetricHeatWPerM3 "${String(input.volumetricHeatWPerM3)}". Expected a finite number.`,
    });
  }
  if (
    input.initialTempC !== undefined
    && (typeof input.initialTempC !== 'number' || !Number.isFinite(input.initialTempC))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid initialTempC "${String(input.initialTempC)}". Expected a finite number.`,
    });
  }
  if (
    input.ambientTempC !== undefined
    && (typeof input.ambientTempC !== 'number' || !Number.isFinite(input.ambientTempC))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid ambientTempC "${String(input.ambientTempC)}". Expected a finite number.`,
    });
  }
  if (input.includePcbHeatSources !== undefined && typeof input.includePcbHeatSources !== 'boolean') {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: 'includePcbHeatSources must be a boolean.',
    });
  }
  const includePcbHeatSources = input.includePcbHeatSources ?? true;
  if (
    input.durationSec !== undefined
    && (typeof input.durationSec !== 'number' || !Number.isFinite(input.durationSec) || !(input.durationSec > 0))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid durationSec "${String(input.durationSec)}". Expected a finite number > 0.`,
    });
  }
  if (
    input.maxAllowedTempC !== undefined
    && (typeof input.maxAllowedTempC !== 'number' || !Number.isFinite(input.maxAllowedTempC))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_INPUT',
      message: `Invalid maxAllowedTempC "${String(input.maxAllowedTempC)}". Expected a finite number.`,
    });
  }
  const explicitBoundaries = input.boundaries !== undefined
    ? normalizeThermalBoundaries(input.boundaries as Readonly<Record<string, unknown>>)
    : undefined;

  const checkConvergence = input.checkConvergence === true;
  if (input.checkConvergence !== undefined && typeof input.checkConvergence !== 'boolean') {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_CONVERGENCE_OPTIONS',
      message: 'checkConvergence must be a boolean.',
    });
  }
  const convergenceThresholdPct = input.convergenceThresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  if (
    input.convergenceThresholdPct !== undefined
    && (typeof input.convergenceThresholdPct !== 'number' || !Number.isFinite(input.convergenceThresholdPct) || input.convergenceThresholdPct <= 0 || input.convergenceThresholdPct > 100)
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_CONVERGENCE_OPTIONS',
      message: `Invalid convergenceThresholdPct "${String(input.convergenceThresholdPct)}". Expected a finite number in (0, 100].`,
    });
  }
  const refinementFactor = input.refinementFactor ?? DEFAULT_THERMAL_REFINEMENT_FACTOR;
  if (
    input.refinementFactor !== undefined
    && (typeof input.refinementFactor !== 'number' || !Number.isFinite(input.refinementFactor) || input.refinementFactor < 1.1 || input.refinementFactor > 3.0)
  ) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_CONVERGENCE_OPTIONS',
      message: `Invalid refinementFactor "${String(input.refinementFactor)}". Expected a finite number in [1.1, 3.0].`,
    });
  }
  const levels: 2 | 3 = input.levels ?? 2;
  if (input.levels !== undefined && input.levels !== 2 && input.levels !== 3) {
    throw new CliRefusalError({
      code: 'INVALID_THERMAL_CONVERGENCE_OPTIONS',
      message: `Invalid levels "${String(input.levels)}". Expected 2 or 3.`,
    });
  }

  const { bodyKey, brep } = pickSolidBody(doc, input.body);
  const bounds = brepEnclosingBounds(brep);
  const boundsMM: readonly [ThermalVec3, ThermalVec3] = [
    [bounds.min[0], bounds.min[1], bounds.min[2]],
    [bounds.max[0], bounds.max[1], bounds.max[2]],
  ];

  // Connect PCB component thermal declarations when present in `doc.pcb` (#4893).
  // Documents without any PCB thermal declarations stay 100% unchanged.
  if (doc.pcb !== undefined && doc.pcb !== null) {
    if (typeof doc.pcb !== 'object' || Array.isArray(doc.pcb)) {
      throw new CliRefusalError({
        code: 'INVALID_PCB_THERMAL_SPEC',
        message: 'Document pcb state must be an object.',
      });
    }
    if (doc.pcb.components !== undefined && !Array.isArray(doc.pcb.components)) {
      throw new CliRefusalError({
        code: 'INVALID_PCB_THERMAL_SPEC',
        message: 'Document pcb.components must be an array.',
      });
    }
    for (let i = 0; i < (doc.pcb.components ?? []).length; i++) {
      const comp = doc.pcb.components[i] as unknown;
      if (!comp || typeof comp !== 'object' || Array.isArray(comp)) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Invalid PCB component entry at index ${i}: expected an object.`,
        });
      }
    }
  }

  const hasPcbThermalDeclarations = Boolean(
    doc.pcb && Array.isArray(doc.pcb.components) && doc.pcb.components.some(c => c.thermal !== undefined),
  );
  const autoHeatSources: ThermalHeatSourceBox[] = [];
  const extraWarnings: string[] = [];
  let pcbThermal: AnalyzeThermalPcbReport | undefined;

  if (hasPcbThermalDeclarations && doc.pcb) {
    if (typeof doc.pcb.thicknessMM !== 'number' || !Number.isFinite(doc.pcb.thicknessMM) || !(doc.pcb.thicknessMM > 0)) {
      throw new CliRefusalError({
        code: 'INVALID_PCB_THERMAL_SPEC',
        message: `Invalid pcb.thicknessMM "${String(doc.pcb.thicknessMM)}". Expected a finite number > 0.`,
      });
    }
    const seenIds = new Set<string>();
    for (let i = 0; i < doc.pcb.components.length; i++) {
      const comp = doc.pcb.components[i];
      if (typeof comp.id !== 'string' || comp.id.trim().length === 0) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `PCB component at index ${i} must have a non-empty string id.`,
        });
      }
      if (seenIds.has(comp.id)) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Duplicate PCB component id "${comp.id}" at index ${i}. Component ids must be unique for thermal attribution.`,
        });
      }
      seenIds.add(comp.id);
      if (!comp.thermal) continue;

      const label = typeof comp.refdes === 'string' && comp.refdes.trim().length > 0 ? comp.refdes : comp.id;
      const valid = validatePcbComponentThermalSpec(comp.thermal);
      if (!valid.ok) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Invalid PCB thermal declaration on "${label}": ${valid.error}`,
        });
      }
      const pos = comp.positionMM as unknown;
      if (
        !Array.isArray(pos)
        || pos.length !== 3
        || !pos.every(v => typeof v === 'number' && Number.isFinite(v))
      ) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Invalid positionMM on PCB component "${label}". Expected [x, y, z] of 3 finite numbers.`,
        });
      }
      if (typeof comp.heightMM !== 'number' || !Number.isFinite(comp.heightMM) || !(comp.heightMM > 0)) {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Invalid heightMM "${String(comp.heightMM)}" on PCB component "${label}". Expected a finite number > 0.`,
        });
      }
      if (comp.side !== 'F.Cu' && comp.side !== 'B.Cu') {
        throw new CliRefusalError({
          code: 'INVALID_PCB_THERMAL_SPEC',
          message: `Invalid side "${String(comp.side)}" on PCB component "${label}". Expected "F.Cu" or "B.Cu".`,
        });
      }
      const maybeDims = comp as unknown as { widthMM?: unknown; lengthMM?: unknown };
      for (const dimKey of ['widthMM', 'lengthMM'] as const) {
        const dimVal = maybeDims[dimKey];
        if (dimVal !== undefined && (typeof dimVal !== 'number' || !Number.isFinite(dimVal) || !(dimVal > 0))) {
          throw new CliRefusalError({
            code: 'INVALID_PCB_THERMAL_SPEC',
            message: `Invalid ${dimKey} "${String(dimVal)}" on PCB component "${label}". Expected a finite number > 0.`,
          });
        }
      }
    }

    const ambientTempC = inferAmbientTempC(input, explicitBoundaries);
    const rawPcb = analyzePcbComponentsThermal(doc.pcb, { ambientTempC });
    const components: AnalyzeThermalPcbComponentEntry[] = [];
    let placedPowerW = 0;
    let placedHeatSourceCount = 0;
    let unplacedHeatSourceCount = 0;
    let datasheetCount = 0;
    let manualCount = 0;
    let estimatedCount = 0;
    const estimatedRefdeses: string[] = [];
    const outsideRefdeses: string[] = [];

    for (const item of rawPcb.results) {
      if (item.source === 'datasheet') datasheetCount += 1;
      else if (item.source === 'manual') manualCount += 1;
      else {
        estimatedCount += 1;
        estimatedRefdeses.push(item.refdes);
      }

      let heatSourcePlaced = false;
      let placementKind: PcbHeatSourcePlacementKind = includePcbHeatSources ? 'outside-domain' : 'disabled';
      if (includePcbHeatSources && item.heatSource) {
        const mapped = mapPcbHeatSourceToDomain(item.heatSource, boundsMM, resolution);
        placementKind = mapped.kind;
        if (mapped.placed) {
          heatSourcePlaced = true;
          placedHeatSourceCount += 1;
          placedPowerW += item.heatSource.powerW;
          autoHeatSources.push(mapped.box);
        } else {
          unplacedHeatSourceCount += 1;
          outsideRefdeses.push(item.refdes);
        }
      }

      components.push({
        id: item.id,
        refdes: item.refdes,
        powerW: item.powerW,
        rThermalCPerW: item.rThermalCPerW,
        thermalModel: item.thermalModel,
        estimatedJunctionTempC: item.estimatedJunctionTempC,
        maxJunctionTempC: item.maxJunctionTempC,
        marginC: item.marginC,
        pass: item.pass,
        status: item.pass ? 'pass' : 'fail',
        source: item.source,
        isEstimated: item.source === 'estimated',
        ...(item.sourceNote !== undefined ? { sourceNote: item.sourceNote } : {}),
        heatSourcePlaced,
        placementKind,
        ...(item.heatSource
          ? {
              heatSource: {
                centerMM: item.heatSource.centerMM,
                minMM: item.heatSource.minMM,
                maxMM: item.heatSource.maxMM,
                powerW: item.heatSource.powerW,
                source: item.heatSource.source,
                ...(item.heatSource.sourceNote !== undefined ? { sourceNote: item.heatSource.sourceNote } : {}),
              },
            }
          : {}),
      });
    }

    // Also evaluate 0 W declared components against ambientTempC vs maxJunctionTempC (e.g. ambient > maxTj fails honestly).
    for (const comp of doc.pcb.components) {
      const thermal = comp.thermal;
      if (!thermal || thermal.powerW > 0) continue;
      if (thermal.source === 'datasheet') datasheetCount += 1;
      else if (thermal.source === 'manual') manualCount += 1;
      else {
        estimatedCount += 1;
        estimatedRefdeses.push(comp.refdes);
      }
      const maxJunctionTempC = thermal.maxJunctionTempC ?? 105;
      const estimatedJunctionTempC = roundNum(ambientTempC, 2);
      const marginC = roundNum(maxJunctionTempC - estimatedJunctionTempC, 2);
      const pass = marginC >= 0;
      const thermalModel: PcbThermalModelKind =
        thermal.thetaJaCPerW !== undefined
          ? 'declared-theta-ja'
          : thermal.thetaJcCPerW !== undefined
            ? 'declared-theta-jc'
            : 'via-path';
      components.push({
        id: comp.id,
        refdes: comp.refdes,
        powerW: 0,
        rThermalCPerW: roundNum(thermal.thetaJaCPerW ?? thermal.thetaJcCPerW ?? 0, 3),
        thermalModel,
        estimatedJunctionTempC,
        maxJunctionTempC,
        marginC,
        pass,
        status: pass ? 'pass' : 'fail',
        source: thermal.source,
        isEstimated: thermal.source === 'estimated',
        ...(thermal.sourceNote !== undefined ? { sourceNote: thermal.sourceNote } : {}),
        heatSourcePlaced: false,
        placementKind: includePcbHeatSources ? 'zero-power' : 'disabled',
      });
    }

    const failingCount = components.filter(c => !c.pass).length;
    const minMarginC = components.length > 0 ? roundNum(Math.min(...components.map(c => c.marginC)), 2) : null;
    const peakJunctionTempC = components.length > 0
      ? roundNum(Math.max(...components.map(c => c.estimatedJunctionTempC)), 2)
      : null;

    if (estimatedRefdeses.length > 0) {
      extraWarnings.push(
        `PCB thermal declaration(s) for ${estimatedRefdeses.join(', ')} use estimated provenance; verify against datasheets before sign-off.`,
      );
    }
    if (rawPcb.uninspected.length > 0) {
      extraWarnings.push(
        `${rawPcb.uninspected.length} PCB component(s) lack thermal declarations and remain uninspected: ${rawPcb.uninspected.map(u => u.refdes).join(', ')}.`,
      );
    }
    if (outsideRefdeses.length > 0) {
      extraWarnings.push(
        `PCB heat source(s) for ${outsideRefdeses.join(', ')} lie outside analyzed body "${bodyKey}" bounds and were excluded from the 3D conduction grid.`,
      );
    }

    pcbThermal = {
      heatSourcesIncluded: includePcbHeatSources,
      ambientTempC: roundNum(ambientTempC, 3),
      totalPowerW: rawPcb.totalPowerW,
      placedPowerW: roundNum(placedPowerW, 4),
      components,
      uninspected: rawPcb.uninspected,
      provenanceSummary: {
        datasheetCount,
        manualCount,
        estimatedCount,
        hasEstimatedValues: estimatedCount > 0,
      },
      summary: {
        totalComponents: rawPcb.summary.totalComponents,
        declaredCount: rawPcb.summary.declaredCount,
        heatSourceCount: rawPcb.summary.heatSourceCount,
        placedHeatSourceCount,
        unplacedHeatSourceCount,
        zeroPowerCount: rawPcb.summary.zeroPowerCount,
        uninspectedCount: rawPcb.summary.uninspectedCount,
        failingCount,
        peakJunctionTempC,
        minMarginC,
        ok: failingCount === 0,
        complete: rawPcb.summary.complete,
      },
    };
  }

  // When PCB thermal declarations are active (not opted out) and no explicit boundaries were provided,
  // use passive convective cooling at ambientTempC even if 0 W or all sources lie outside the domain
  // (never inject the legacy synthetic 5000 W/m^2 wall heat flux).
  const boundaries = explicitBoundaries
    ?? (pcbThermal && includePcbHeatSources
      ? buildPassivePcbCoolingBoundaries(pcbThermal.ambientTempC)
      : DEFAULT_THERMAL_BOUNDARIES);

  const solved = solveThermalConduction3D({
    boundsMM,
    resolution,
    material: materialId,
    boundaries,
    ...(input.volumetricHeatWPerM3 !== undefined ? { volumetricHeatWPerM3: input.volumetricHeatWPerM3 } : {}),
    ...(autoHeatSources.length > 0 ? { heatSources: autoHeatSources } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.initialTempC !== undefined ? { initialTempC: input.initialTempC } : {}),
    ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
  });

  const maxAllowedTempC = input.maxAllowedTempC !== undefined ? input.maxAllowedTempC : null;
  let meshConvergence: ThermalMeshConvergenceReport | undefined;
  if (checkConvergence) {
    try {
      meshConvergence = runThermalMeshConvergenceSweep({
        boundsMM,
        material: materialId,
        baselineResolution: resolution,
        boundaries,
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.volumetricHeatWPerM3 !== undefined ? { volumetricHeatWPerM3: input.volumetricHeatWPerM3 } : {}),
        ...(autoHeatSources.length > 0 ? { heatSources: autoHeatSources } : {}),
        ...(input.initialTempC !== undefined ? { initialTempC: input.initialTempC } : {}),
        ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
        baselineSolve: solved,
        convergenceThresholdPct,
        refinementFactor,
        levels,
      });
    } catch (err) {
      if (err instanceof CliRefusalError) throw err;
      throw new CliRefusalError({
        code: 'THERMAL_CONVERGENCE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let thermalStatus: ThermalCheckStatus;
  const pcbFailed = Boolean(pcbThermal && includePcbHeatSources && !pcbThermal.summary.ok);
  if (!solved.converged) {
    thermalStatus = 'unconverged';
  } else if (meshConvergence && !meshConvergence.meshConverged) {
    thermalStatus = 'unconverged';
  } else {
    const peakTempC = meshConvergence
      ? Math.max(solved.maxTempC, ...meshConvergence.levels.map(l => l.maxTempC))
      : solved.maxTempC;
    const bodyOk = maxAllowedTempC === null || peakTempC <= maxAllowedTempC;
    thermalStatus = bodyOk && !pcbFailed ? 'pass' : 'fail';
  }
  const passed = thermalStatus === 'pass';
  const combinedWarnings = [
    ...(meshConvergence?.warnings ?? []),
    ...extraWarnings,
  ];

  return {
    schema: 'barocss-cae-thermal',
    version: 1,
    ok: true,
    bodyKey,
    material: materialId,
    mode: solved.mode,
    resolution: solved.resolution,
    converged: solved.converged,
    iterations: solved.iterations,
    maxResidualC: roundNum(solved.maxResidualC, 8),
    simulatedTimeSec: roundNum(solved.simulatedTimeSec, 6),
    minTempC: roundNum(solved.minTempC, 4),
    maxTempC: roundNum(solved.maxTempC, 4),
    meanTempC: roundNum(solved.meanTempC, 4),
    deltaTempC: roundNum(solved.maxTempC - solved.minTempC, 4),
    maxHeatFluxWPerM2: roundNum(solved.maxHeatFluxWPerM2, 4),
    totalHeatGenerationW: roundNum(solved.totalHeatGenerationW, 6),
    maxAllowedTempC,
    thermalStatus,
    passed,
    ...(meshConvergence
      ? {
          meshConverged: meshConvergence.meshConverged,
          recommendedResolution: meshConvergence.recommendedResolution,
          meshConvergence,
        }
      : {}),
    ...(meshConvergence || combinedWarnings.length > 0 ? { warnings: combinedWarnings } : {}),
    meshConvergencePolicy: DEFAULT_MESH_CONVERGENCE_POLICY,
    ...(pcbThermal ? { pcbThermal } : {}),
    evidence: buildAnalysisEvidenceReport({
      kind: 'thermal',
      passed,
      observation: {
        metric: 'max_temp_c',
        observed: roundNum(solved.maxTempC, 4),
        ...(maxAllowedTempC !== null ? { expected: roundNum(maxAllowedTempC, 4) } : {}),
        unit: 'C',
      },
      doc,
      convergenceSweepRun: !!meshConvergence,
      meshConverged: meshConvergence?.meshConverged,
      convergenceThresholdPct,
    }),
  };
}

// ---- 3. DFM Manufacturability (`analyze_dfm`) ----

export interface AnalyzeDfmInput {
  readonly body?: string;
  readonly minWallMM?: number;
  readonly maxWallMM?: number;
  readonly minToolRadiusMM?: number;
  readonly maxHoleAspectRatio?: number;
  readonly maxPocketDepthRatio?: number;
  readonly minDraftAngleDeg?: number;
  readonly pullDirection?: readonly [number, number, number];
}

export interface AnalyzeDfmReport {
  readonly schema: 'barocss-cae-dfm';
  readonly version: 1;
  readonly ok: true;
  readonly bodyKey: string;
  readonly passed: boolean;
  readonly wallThickness: {
    readonly minWallThresholdMM: number;
    readonly globalMinThicknessMM: number;
    readonly globalMaxThicknessMM: number;
    readonly globalMeanThicknessMM: number;
    readonly thinAreaPct: number;
    readonly passedMinWall: boolean;
    readonly passedMaxWall: boolean;
  };
  readonly cncMachinability: {
    readonly machineClass: string;
    readonly setupCount: number;
    readonly unreachableFeatureCount: number;
    readonly buyToFlyRatio: number;
    readonly issueCount: number;
    readonly issues: readonly { readonly severity: string; readonly code: string; readonly message: string }[];
  };
  readonly moldDraftAndUndercut: {
    readonly minDraftThresholdDeg: number;
    readonly minDraftObservedDeg: number;
    readonly insufficientDraftAreaMM2: number;
    readonly undercutTriangleCount: number;
    readonly undercutRegionCount: number;
    readonly recommendedClampingForceKN: number;
  };
  readonly recommendations: readonly string[];
  readonly evidence?: EvidenceReport;
}

export function analyzeDfmForDoc(doc: StudioDoc, input: AnalyzeDfmInput = {}): AnalyzeDfmReport {
  const { bodyKey, brep } = pickSolidBody(doc, input.body);
  const wall = analyzeWallThicknessField(brep, {
    ...(input.minWallMM !== undefined ? { minWallMM: input.minWallMM } : {}),
    ...(input.maxWallMM !== undefined ? { maxWallMM: input.maxWallMM } : {}),
  });
  const cnc = analyzeCncMachinability(brep, {
    ...(input.minToolRadiusMM !== undefined ? { minToolRadiusMM: input.minToolRadiusMM } : {}),
    ...(input.maxHoleAspectRatio !== undefined ? { maxHoleAspectRatio: input.maxHoleAspectRatio } : {}),
    ...(input.maxPocketDepthRatio !== undefined ? { maxPocketDepthRatio: input.maxPocketDepthRatio } : {}),
  });
  const tess = tessellateBrep(brep);
  const mold = analyzeMoldParting(
    { positions: tess.positions, indices: tess.indices },
    {
      ...(input.pullDirection ? { pullDirection: input.pullDirection } : {}),
      ...(input.minDraftAngleDeg !== undefined ? { minDraftAngleDeg: input.minDraftAngleDeg } : {}),
    },
  );

  const recommendations: string[] = [];
  if (!wall.passedMinWall) {
    recommendations.push(
      `Thicken thin walls (measured ${roundNum(wall.globalMinThicknessMM, 2)} mm < minimum ${wall.minWallMM} mm).`,
    );
  }
  if (!wall.passedMaxWall && wall.maxWallMM !== null) {
    recommendations.push(
      `Core out thick sections (measured ${roundNum(wall.globalMaxThicknessMM, 2)} mm > maximum ${wall.maxWallMM} mm) to reduce sink/warpage.`,
    );
  }
  if (cnc.unreachableFeatureIds.length > 0) {
    recommendations.push(
      `Re-orient or open ${cnc.unreachableFeatureIds.length} unreachable CNC feature(s) to reduce multi-axis setups.`,
    );
  }
  for (const issue of cnc.issues.slice(0, 4)) {
    recommendations.push(`[CNC:${issue.code}] ${issue.message}`);
  }
  if (mold.undercutRegions.length > 0) {
    recommendations.push(
      `Resolve ${mold.undercutRegions.length} undercut region(s) along the pull axis (or add side-actions/lifters for molding).`,
    );
  }
  if (mold.insufficientDraftAreaMM2 > 1e-2) {
    recommendations.push(
      `Add >= ${mold.minDraftAngleDeg} deg draft to vertical walls (${roundNum(mold.insufficientDraftAreaMM2, 1)} mm2 below threshold).`,
    );
  }

  const criticalCncIssues = cnc.issues.filter(i => i.severity === 'error').length;
  const passed = wall.passedMinWall && wall.passedMaxWall && criticalCncIssues === 0 && cnc.unreachableFeatureIds.length === 0;

  return {
    schema: 'barocss-cae-dfm',
    version: 1,
    ok: true,
    bodyKey,
    passed,
    wallThickness: {
      minWallThresholdMM: roundNum(wall.minWallMM, 4),
      globalMinThicknessMM: roundNum(wall.globalMinThicknessMM, 4),
      globalMaxThicknessMM: roundNum(wall.globalMaxThicknessMM, 4),
      globalMeanThicknessMM: roundNum(wall.globalMeanThicknessMM, 4),
      thinAreaPct: roundNum(wall.thinAreaPct, 2),
      passedMinWall: wall.passedMinWall,
      passedMaxWall: wall.passedMaxWall,
    },
    cncMachinability: {
      machineClass: cnc.machineClass,
      setupCount: cnc.setupCount,
      unreachableFeatureCount: cnc.unreachableFeatureIds.length,
      buyToFlyRatio: roundNum(cnc.buyToFlyRatio, 3),
      issueCount: cnc.issues.length,
      issues: cnc.issues.map(i => ({ severity: i.severity, code: i.code, message: i.message })),
    },
    moldDraftAndUndercut: {
      minDraftThresholdDeg: roundNum(mold.minDraftAngleDeg, 3),
      minDraftObservedDeg: roundNum(mold.minDraftObservedDeg, 3),
      insufficientDraftAreaMM2: roundNum(mold.insufficientDraftAreaMM2, 3),
      undercutTriangleCount: mold.undercutTriangleCount,
      undercutRegionCount: mold.undercutRegions.length,
      recommendedClampingForceKN: roundNum(mold.recommendedClampingForceKN, 2),
    },
    recommendations,
    evidence: buildAnalysisEvidenceReport({
      kind: 'dfm',
      passed,
      observation: {
        metric: 'dfm_passed',
        observed: passed,
        expected: true,
      },
      doc,
    }),
  };
}

// ---- 4. Tolerance Stack-Up (`analyze_tolerance`) ----

export interface AnalyzeToleranceInput {
  readonly contributors: readonly ToleranceContributor1D[];
  readonly spec?: ToleranceSpecLimits;
  readonly targetCpk?: number;
  readonly monteCarloSamples?: number;
  readonly seed?: number;
  /** Optional document to bind this tolerance evidence report against. */
  readonly doc?: StudioDoc;
  readonly specCanonical?: string;
}

export interface AnalyzeToleranceReport {
  readonly schema: 'barocss-cae-tolerance';
  readonly version: 1;
  readonly ok: true;
  readonly nominal: number;
  readonly mean: number;
  readonly worstCase: {
    readonly min: number;
    readonly max: number;
    readonly halfBand: number;
    readonly passesSpec: boolean | null;
  };
  readonly rss: {
    readonly sigma: number;
    readonly threeSigmaHalfBand: number;
    readonly min3Sigma: number;
    readonly max3Sigma: number;
    readonly passesSpec: boolean | null;
  };
  readonly capability: {
    readonly cp: number | null;
    readonly cpk: number | null;
    readonly estimatedYieldPct: number | null;
    readonly ppmDefect: number | null;
  };
  readonly contributors: readonly {
    readonly id: string;
    readonly name: string;
    readonly sensitivity: number;
    readonly varianceSharePct: number;
    readonly worstCaseSharePct: number;
  }[];
  readonly targetCpk: number;
  readonly passed: boolean | null;
  readonly evidence?: EvidenceReport;
}

export function analyzeToleranceStackUp(input: AnalyzeToleranceInput): AnalyzeToleranceReport {
  if (!Array.isArray(input.contributors) || input.contributors.length === 0) {
    throw new CliRefusalError({
      code: 'TOLERANCE_EMPTY_CONTRIBUTORS',
      message: 'analyze_tolerance requires a non-empty contributors array.',
    });
  }
  if (
    input.targetCpk !== undefined
    && (typeof input.targetCpk !== 'number' || !Number.isFinite(input.targetCpk) || !(input.targetCpk > 0))
  ) {
    throw new CliRefusalError({
      code: 'INVALID_TARGET_CPK',
      message: `Invalid targetCpk "${String(input.targetCpk)}". Expected a finite number > 0.`,
    });
  }
  const targetCpk = input.targetCpk ?? 1.33;
  const result = analyzeToleranceStackUp1D(input.contributors, {
    ...(input.spec ? { spec: input.spec } : {}),
    ...(input.monteCarloSamples !== undefined ? { monteCarloSamples: input.monteCarloSamples } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
  });
  const hasSpecLimits =
    input.spec !== undefined
    && input.spec !== null
    && (input.spec.lsl !== undefined || input.spec.usl !== undefined);
  const cap = result.rss.capability;
  const rawCpk = cap.cpk;
  const finiteCp = cap.cp !== null && Number.isFinite(cap.cp) ? cap.cp : null;
  const finiteCpk = rawCpk !== null && Number.isFinite(rawCpk) ? rawCpk : null;
  const worstCasePassesSpec: boolean | null = hasSpecLimits ? result.worstCase.passesSpec : null;
  const rssPassesSpec: boolean | null = hasSpecLimits ? cap.passesSpec : null;
  const passed: boolean | null = !hasSpecLimits
    ? null
    : rawCpk !== null
      ? rawCpk >= targetCpk
      : cap.passesSpec && worstCasePassesSpec !== false;

  const totalWc = result.contributors.reduce((sum, c) => sum + Math.abs(c.worstCaseContribution), 0);

  return {
    schema: 'barocss-cae-tolerance',
    version: 1,
    ok: true,
    nominal: roundNum(result.nominal, 6),
    mean: roundNum(result.mean, 6),
    worstCase: {
      min: roundNum(result.worstCase.min, 6),
      max: roundNum(result.worstCase.max, 6),
      halfBand: roundNum(result.worstCase.halfBand, 6),
      passesSpec: worstCasePassesSpec,
    },
    rss: {
      sigma: roundNum(result.rss.sigma, 6),
      threeSigmaHalfBand: roundNum(result.rss.threeSigmaHalfBand, 6),
      min3Sigma: roundNum(result.rss.min3Sigma, 6),
      max3Sigma: roundNum(result.rss.max3Sigma, 6),
      passesSpec: rssPassesSpec,
    },
    capability: {
      cp: hasSpecLimits && finiteCp !== null ? roundNum(finiteCp, 4) : null,
      cpk: hasSpecLimits && finiteCpk !== null ? roundNum(finiteCpk, 4) : null,
      estimatedYieldPct: hasSpecLimits ? roundNum(cap.yieldRate * 100, 4) : null,
      ppmDefect: hasSpecLimits ? roundNum(cap.defectRatePPM, 2) : null,
    },
    contributors: result.contributors.map(c => ({
      id: c.id,
      name: c.name,
      sensitivity: roundNum(c.sensitivity, 4),
      varianceSharePct: roundNum(c.percentContribution, 2),
      worstCaseSharePct: totalWc > 0 ? roundNum((Math.abs(c.worstCaseContribution) / totalWc) * 100, 2) : 0,
    })),
    targetCpk: roundNum(targetCpk, 4),
    passed,
    evidence: buildAnalysisEvidenceReport({
      kind: 'tolerance',
      passed: passed === true,
      status: !hasSpecLimits ? 'NOT_RUN' : (passed ? 'PASS' : 'FAIL'),
      ...(hasSpecLimits
        ? {
            observation: finiteCpk !== null
              ? {
                  metric: 'cpk',
                  observed: roundNum(finiteCpk, 4),
                  expected: roundNum(targetCpk, 4),
                }
              : {
                  metric: 'passes_spec',
                  observed: passed === true,
                  expected: true,
                },
          }
        : {
            gap: 'not_attempted',
            reason: 'No specification limits (lsl/usl) provided; spec compliance was not evaluated.',
          }),
      doc: input.doc,
      specCanonical: input.specCanonical,
    }),
  };
}

export {
  CAM_BACKPLOT_SCHEMA,
  CAM_EMIT_GCODE_SCHEMA,
  CAM_PLAN_SCHEMA,
  CAM_SIMULATE_STOCK_SCHEMA,
  CAM_SOFT_JAW_SCHEMA,
  resolveCamWorkpiece,
  runCamBackplot,
  runCamEmitGCodeForWorkpiece,
  runCamPlanForWorkpiece,
  runCamSimulateStockForWorkpiece,
  runCamSoftJawForWorkpiece,
  type BarocadCompileRuntime,
  type CamBackplotInput,
  type CamBackplotReport,
  type CamEmitGCodeInput,
  type CamEmitGCodeReport,
  type CamPlanInput,
  type CamPlanReport,
  type CamReleaseTier,
  type CamSimulateStockInput,
  type CamSimulateStockReport,
  type CamSoftJawInput,
  type CamSoftJawReport,
  type CamWorkpieceInput,
  type ResolvedCamWorkpiece,
} from './cam.ts';
