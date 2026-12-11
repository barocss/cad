import { brepEnclosingBounds, tessellateBrep, type Brep } from '@barocss/cad';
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
  if (!face) return fallback;
  const norm = face.trim().toLowerCase() as AxisFaceId;
  if (norm in AXIS_FACE_SPEC) return norm;
  throw new CliRefusalError({
    code: 'INVALID_FACE_SIDE',
    message: `Invalid axis face "${face}". Expected one of: -x, +x, -y, +y, -z, +z.`,
  });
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
}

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
  readonly passed: boolean;
  readonly heatmapSvg?: string;
}

export function analyzeFeaForDoc(doc: StudioDoc, input: AnalyzeFeaInput = {}): AnalyzeFeaReport {
  const { bodyKey, label, brep } = pickSolidBody(doc, input.body);
  const materialId: FeaMaterialId = input.material && input.material in FEA_MATERIALS
    ? input.material
    : 'aluminum-6061';
  const matSpec = FEA_MATERIALS[materialId];
  const bounds = brepEnclosingBounds(brep);
  const spanX = bounds.max[0] - bounds.min[0];
  const spanY = bounds.max[1] - bounds.min[1];
  const spanZ = bounds.max[2] - bounds.min[2];
  const maxSpan = Math.max(spanX, spanY, spanZ, 1);
  const minSpan = Math.max(Math.min(spanX, spanY, spanZ), 0.5);
  const autoVoxel = Math.max(minSpan / 3, maxSpan / 8, 0.5);
  const voxelSizeMM = input.voxelSizeMM !== undefined && Number.isFinite(input.voxelSizeMM) && input.voxelSizeMM > 0.1
    ? input.voxelSizeMM
    : roundNum(autoVoxel, 3);

  const voxelized = voxelizeBrepToHexFeaMesh(brep, voxelSizeMM);
  const mesh = voxelized.mesh;
  const fixedFace = resolveAxisFace(input.fixedFace, '-x');
  const loadFace = resolveAxisFace(input.loadFace, '+x');
  const tolMM = Math.max(voxelSizeMM * 0.65, 0.25);

  const fixedSpec = AXIS_FACE_SPEC[fixedFace];
  const loadSpec = AXIS_FACE_SPEC[loadFace];
  const fixedNodes = selectFeaNodesOnPlane(
    mesh,
    planeOriginForBounds(voxelized.boundsMM[0], voxelized.boundsMM[1], fixedFace),
    fixedSpec.normal,
    tolMM,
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
    tolMM,
  );
  const forceVec: readonly [number, number, number] = input.loadForceN ?? [0, 0, -100];
  const perNode: FeaVec3 = loadNodes.length > 0
    ? [forceVec[0] / loadNodes.length, forceVec[1] / loadNodes.length, forceVec[2] / loadNodes.length]
    : [0, 0, 0];

  const solved = solveStructuralFea3D({
    mesh,
    material: materialId,
    constraints: fixedNodes.map(nodeIndex => ({ nodeIndex })),
    loads: loadNodes.map(nodeIndex => ({ nodeIndex, forceN: perNode })),
    ...(input.gravityMPerS2 ? { gravityMPerS2: input.gravityMPerS2 } : {}),
    formulation: 'sri',
  });

  const targetSafetyFactor = input.targetSafetyFactor !== undefined && Number.isFinite(input.targetSafetyFactor) && input.targetSafetyFactor > 0
    ? input.targetSafetyFactor
    : 1.5;
  const passed = solved.converged && solved.minSafetyFactor >= targetSafetyFactor;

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
    passed,
    ...(input.includeHeatmapSvg ? { heatmapSvg: renderFeaStressHeatmapSvg(mesh, solved, { title: `${label} von Mises Stress` }) } : {}),
  };
}

// ---- 2. Thermal Conduction (`analyze_thermal`) ----

export interface AnalyzeThermalInput {
  readonly body?: string;
  readonly material?: ThermalMaterialId;
  readonly resolution?: readonly [number, number, number];
  readonly mode?: 'steady' | 'transient';
  readonly boundaries?: Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>>;
  readonly volumetricHeatWPerM3?: number;
  readonly initialTempC?: number;
  readonly durationSec?: number;
  readonly maxAllowedTempC?: number;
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
  readonly passed: boolean;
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
  if (!raw || Object.keys(raw).length === 0) return DEFAULT_THERMAL_BOUNDARIES;
  const out: Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>> = {};
  for (const [key, val] of Object.entries(raw)) {
    const face = THERMAL_FACE_ALIASES[key];
    if (!face || !val || typeof val !== 'object') continue;
    const bc = val as Record<string, unknown>;
    if ((bc.kind === 'fixed' || bc.kind === 'fixed-temp') && typeof bc.tempC === 'number') {
      out[face] = { kind: 'fixed-temp', tempC: bc.tempC };
    } else if (bc.kind === 'heat-flux' && typeof bc.fluxWPerM2 === 'number') {
      out[face] = { kind: 'heat-flux', fluxWPerM2: bc.fluxWPerM2 };
    } else if (bc.kind === 'convection' && typeof bc.hWPerM2K === 'number' && typeof bc.ambientTempC === 'number') {
      out[face] = { kind: 'convection', hWPerM2K: bc.hWPerM2K, ambientTempC: bc.ambientTempC };
    } else if (bc.kind === 'insulated') {
      out[face] = { kind: 'insulated' };
    }
  }
  return Object.keys(out).length > 0 ? out : DEFAULT_THERMAL_BOUNDARIES;
}

export function analyzeThermalForDoc(doc: StudioDoc, input: AnalyzeThermalInput = {}): AnalyzeThermalReport {
  const { bodyKey, brep } = pickSolidBody(doc, input.body);
  const materialId: ThermalMaterialId = input.material && input.material in THERMAL_MATERIALS
    ? input.material
    : 'aluminum-6061';
  const bounds = brepEnclosingBounds(brep);
  const boundsMM: readonly [ThermalVec3, ThermalVec3] = [
    [bounds.min[0], bounds.min[1], bounds.min[2]],
    [bounds.max[0], bounds.max[1], bounds.max[2]],
  ];
  const res = input.resolution ?? [10, 8, 8];
  const resolution: readonly [number, number, number] = [
    Math.max(2, Math.min(32, Math.floor(res[0]))),
    Math.max(2, Math.min(32, Math.floor(res[1]))),
    Math.max(2, Math.min(32, Math.floor(res[2]))),
  ];
  const boundaries = normalizeThermalBoundaries(input.boundaries as Readonly<Record<string, unknown>> | undefined);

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

  const maxAllowedTempC = input.maxAllowedTempC !== undefined && Number.isFinite(input.maxAllowedTempC)
    ? input.maxAllowedTempC
    : null;
  const passed = solved.converged && (maxAllowedTempC === null || solved.maxTempC <= maxAllowedTempC);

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
    passed,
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
  };
}

// ---- 4. Tolerance Stack-Up (`analyze_tolerance`) ----

export interface AnalyzeToleranceInput {
  readonly contributors: readonly ToleranceContributor1D[];
  readonly spec?: ToleranceSpecLimits;
  readonly targetCpk?: number;
  readonly monteCarloSamples?: number;
  readonly seed?: number;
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
}

export function analyzeToleranceStackUp(input: AnalyzeToleranceInput): AnalyzeToleranceReport {
  if (!Array.isArray(input.contributors) || input.contributors.length === 0) {
    throw new CliRefusalError({
      code: 'TOLERANCE_EMPTY_CONTRIBUTORS',
      message: 'analyze_tolerance requires a non-empty contributors array.',
    });
  }
  const result = analyzeToleranceStackUp1D(input.contributors, {
    ...(input.spec ? { spec: input.spec } : {}),
    ...(input.monteCarloSamples !== undefined ? { monteCarloSamples: input.monteCarloSamples } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
  });
  const targetCpk = input.targetCpk !== undefined && Number.isFinite(input.targetCpk) && input.targetCpk > 0
    ? input.targetCpk
    : 1.33;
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
  };
}
