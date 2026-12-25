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
  type ThermalMaterialId,
  type ThermalVec3,
} from '@barocss/cad-cae/thermal';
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
  const hasNonZeroForce = forceVec[0] !== 0 || forceVec[1] !== 0 || forceVec[2] !== 0;
  const hasGravity = gravityVec !== undefined && (gravityVec[0] !== 0 || gravityVec[1] !== 0 || gravityVec[2] !== 0);
  if (loadNodes.length === 0 && (hasNonZeroForce || !hasGravity)) {
    throw new CliRefusalError({
      code: 'FEA_NO_LOAD_NODES',
      message: `No FEA mesh nodes found on loadFace "${loadFace}". Try a finer voxelSizeMM or check the load face side.`,
    });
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
      ? Math.min(solved.minSafetyFactor, ...meshConvergence.levels.map(l => l.minSafetyFactor))
      : solved.minSafetyFactor;
    safetyStatus = worstFoS >= targetSafetyFactor ? 'pass' : 'fail';
  }
  const passed = safetyStatus === 'pass';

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
    minSafetyFactor: roundNum(solved.minSafetyFactor, 4),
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
      observation: {
        metric: 'min_safety_factor',
        observed: roundNum(solved.minSafetyFactor, 4),
        expected: roundNum(targetSafetyFactor, 4),
      },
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
  const boundaries = normalizeThermalBoundaries(input.boundaries as Readonly<Record<string, unknown>> | undefined);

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

  const solved = solveThermalConduction3D({
    boundsMM,
    resolution,
    material: materialId,
    boundaries,
    ...(input.volumetricHeatWPerM3 !== undefined ? { volumetricHeatWPerM3: input.volumetricHeatWPerM3 } : {}),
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
  if (!solved.converged) {
    thermalStatus = 'unconverged';
  } else if (meshConvergence && !meshConvergence.meshConverged) {
    thermalStatus = 'unconverged';
  } else {
    const peakTempC = meshConvergence
      ? Math.max(solved.maxTempC, ...meshConvergence.levels.map(l => l.maxTempC))
      : solved.maxTempC;
    thermalStatus = maxAllowedTempC === null || peakTempC <= maxAllowedTempC ? 'pass' : 'fail';
  }
  const passed = thermalStatus === 'pass';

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
          warnings: meshConvergence.warnings,
          meshConvergence,
        }
      : {}),
    meshConvergencePolicy: DEFAULT_MESH_CONVERGENCE_POLICY,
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
  readonly passed: boolean;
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
  const cap = result.rss.capability;
  const cpk = cap.cpk;
  const passed = cpk !== null
    ? cpk >= targetCpk
    : cap.passesSpec && result.worstCase.passesSpec !== false;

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
      passesSpec: result.worstCase.passesSpec,
    },
    rss: {
      sigma: roundNum(result.rss.sigma, 6),
      threeSigmaHalfBand: roundNum(result.rss.threeSigmaHalfBand, 6),
      min3Sigma: roundNum(result.rss.min3Sigma, 6),
      max3Sigma: roundNum(result.rss.max3Sigma, 6),
      passesSpec: input.spec ? cap.passesSpec : null,
    },
    capability: {
      cp: cap.cp !== null ? roundNum(cap.cp, 4) : null,
      cpk: cpk !== null ? roundNum(cpk, 4) : null,
      estimatedYieldPct: roundNum(cap.yieldRate * 100, 4),
      ppmDefect: roundNum(cap.defectRatePPM, 2),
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
      passed,
      observation: {
        metric: cpk !== null ? 'cpk' : 'passes_spec',
        observed: cpk !== null ? roundNum(cpk, 4) : passed,
        expected: cpk !== null ? roundNum(targetCpk, 4) : true,
      },
      doc: input.doc,
      specCanonical: input.specCanonical,
    }),
  };
}
