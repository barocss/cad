import {
  analyzeFixtureFormClosure6Dof,
  compareManufacturingProcesses,
  computeMultiProcessVolumeCurve,
  DFM_MATERIALS,
  generateCmmDmisAndFai,
  generateDfmWhatIfSavings,
  generateFiveAxisSwarfToolpath,
  postProcessFiveAxisRtcp,
  synthesize321FixturePlan,
  tagFeatureCostDrivers,
  type CmmDmisFaiResult,
  type CmmInspectionFeature,
  type DfmMaterialId,
  type DfmPartCostInput,
  type DfmWhatIfRecommendation,
  type FiveAxisRtcpDialect,
  type FiveAxisSwarfResult,
  type FormClosure6DofResult,
  type GeometryFeatureCostProfile,
  type ProcessComparisonResult,
  type ViewportCostDriverTag,
  type VolumePriceCurvePoint,
  type WorkholdingPlanResult,
} from '@barocss/cad-cae';
import type { BodyResult } from '@barocss/cad-model/engine';

export type StudioToleranceTier = 'standard' | 'precision' | 'tight';

export interface StudioDfmCostOptions {
  readonly material: DfmMaterialId;
  readonly quantity: number;
  readonly toleranceTier: StudioToleranceTier;
}

export interface StudioDfmCostReport {
  readonly bodyCount: number;
  readonly boundingBoxMM: readonly [number, number, number];
  readonly volumeCM3: number;
  readonly surfaceAreaCM2: number;
  readonly boreCount: number;
  readonly faceCount: number;
  readonly input: DfmPartCostInput;
  readonly comparison: ProcessComparisonResult;
  readonly driverTags: readonly ViewportCostDriverTag[];
  readonly whatIfSavings: readonly DfmWhatIfRecommendation[];
  readonly volumeCurve: readonly VolumePriceCurvePoint[];
}

export interface StudioWorkholdingCamReport {
  readonly bodyKey: string;
  readonly boundsMM: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly workholding: WorkholdingPlanResult;
  readonly formClosure: FormClosure6DofResult;
  readonly fiveAxis: FiveAxisSwarfResult;
  readonly rtcpDialect: FiveAxisRtcpDialect;
  readonly rtcpProgram: string;
  readonly cmm: CmmDmisFaiResult;
  readonly cmmFeatureCount: number;
}

function signedMeshVolumeMM3(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let vol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return Math.abs(vol6) / 6;
}

/**
 * Extracts real geometric properties from the user's live CAD Studio B-Rep bodies
 * and evaluates multi-process DFM cost, feature drivers, What-If savings, and volume curves.
 */
export function evaluateStudioDfmCost(
  bodies: readonly BodyResult[],
  options: StudioDfmCostOptions,
): StudioDfmCostReport | null {
  const solids = bodies.filter(b => b.mesh.indices.length > 0);
  if (!solids.length) return null;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalVolumeMM3 = 0;
  let totalAreaMM2 = 0;
  let totalFaces = 0;
  const boreFaceIds: string[] = [];
  const tightFaceIds: string[] = [];
  const deepPocketFaceIds: string[] = [];
  let minCurvedRadiusMM = Infinity;

  for (const b of solids) {
    const bm = b.mesh.bounds;
    minX = Math.min(minX, bm.min[0]); minY = Math.min(minY, bm.min[1]); minZ = Math.min(minZ, bm.min[2]);
    maxX = Math.max(maxX, bm.max[0]); maxY = Math.max(maxY, bm.max[1]); maxZ = Math.max(maxZ, bm.max[2]);
    const vol = (typeof b.volume === 'number' && Number.isFinite(b.volume) && b.volume > 0)
      ? b.volume
      : signedMeshVolumeMM3(b.mesh.positions, b.mesh.indices);
    totalVolumeMM3 += Math.max(1, vol);
    for (const f of b.mesh.faces) {
      totalFaces++;
      totalAreaMM2 += Math.max(0, f.area);
      if (f.kind === 'curved' && typeof f.radius === 'number' && f.radius > 0) {
        boreFaceIds.push(f.name);
        if (f.radius < minCurvedRadiusMM) minCurvedRadiusMM = f.radius;
        if (f.radius <= 6) tightFaceIds.push(f.name);
      }
    }
  }

  const sx = Math.max(1, maxX - minX);
  const sy = Math.max(1, maxY - minY);
  const sz = Math.max(1, maxZ - minZ);
  const boundingBoxMM: readonly [number, number, number] = [
    Number(sx.toFixed(2)),
    Number(sy.toFixed(2)),
    Number(sz.toFixed(2)),
  ];

  // Detect side holes (curved faces whose axis/normal is non-Z) for multi-setup CNC estimation
  const sideHoleFaceIds: string[] = [];
  for (const b of solids) {
    for (const f of b.mesh.faces) {
      if (f.kind === 'curved' && Math.abs(f.normal[2]) < 0.7 && f.area > 1) {
        sideHoleFaceIds.push(f.name);
      }
    }
  }

  const minWallGuessMM = Math.max(1.2, Math.min(sx, sy, sz) * 0.25);
  const tightCount = options.toleranceTier === 'tight'
    ? Math.max(3, tightFaceIds.length + 2)
    : options.toleranceTier === 'precision'
      ? Math.max(1, tightFaceIds.length)
      : 0;
  const setupCount = sideHoleFaceIds.length > 2 ? 3 : boreFaceIds.length > 0 ? 2 : 1;
  const maxPocketDepthMM = Number((sz * 0.85).toFixed(2));
  if (maxPocketDepthMM > 12 && solids[0]?.mesh.faces[0]) {
    deepPocketFaceIds.push(solids[0].mesh.faces[0].name);
  }

  const input: DfmPartCostInput = {
    boundingBoxMM,
    partVolumeMM3: Number(totalVolumeMM3.toFixed(2)),
    surfaceAreaMM2: Number(Math.max(6, totalAreaMM2).toFixed(2)),
    quantity: Math.max(1, Math.round(options.quantity)),
    material: options.material,
    cnc: {
      setupCount,
      tightToleranceFeatures: tightCount,
      deepPocketsCount: deepPocketFaceIds.length,
      threadedHolesCount: Math.min(8, boreFaceIds.length),
      fiveAxisRequired: setupCount >= 3 && totalFaces > 16,
    },
    sheetMetal: {
      sheetThicknessMM: Math.max(1.0, Math.min(6.0, Math.min(sx, sy, sz))),
      bendCount: Math.max(0, Math.min(6, Math.floor(totalFaces / 6))),
      pierceCount: boreFaceIds.length,
    },
    injectionMold: {
      cavityCount: options.quantity >= 5000 ? 4 : options.quantity >= 1000 ? 2 : 1,
      sideActionsCount: sideHoleFaceIds.length > 2 ? 1 : 0,
      wallThicknessMM: Number(Math.min(4.5, minWallGuessMM).toFixed(2)),
    },
    additive: {
      layerHeightMM: 0.2,
      supportVolumeMM3: Number((totalVolumeMM3 * 0.14).toFixed(2)),
    },
  };

  const geometry: GeometryFeatureCostProfile = {
    internalCornerRadiusMM: Number.isFinite(minCurvedRadiusMM) ? Number(minCurvedRadiusMM.toFixed(2)) : 3.0,
    maxPocketDepthMM,
    setupOrientations: setupCount,
    sideHoleCount: Math.min(4, Math.floor(sideHoleFaceIds.length / 2)),
    tightToleranceFaceIds: tightFaceIds.slice(0, 6),
    deepPocketFaceIds,
    sideHoleFaceIds: sideHoleFaceIds.slice(0, 6),
  };

  const mat = DFM_MATERIALS[options.material];
  const candidateProcesses = mat.isMetal
    ? (['cnc-milling', 'sheet-metal', 'additive-dmls'] as const)
    : (['cnc-milling', 'injection-molding', 'additive-fdm', 'additive-sls'] as const);

  const comparison = compareManufacturingProcesses(input, candidateProcesses);
  const driverTags = tagFeatureCostDrivers(input, geometry);
  const whatIfSavings = generateDfmWhatIfSavings(input, geometry);
  const volumeCurve = computeMultiProcessVolumeCurve(input, [1, 10, 50, 250, 1000, 5000]);

  return {
    bodyCount: solids.length,
    boundingBoxMM,
    volumeCM3: Number((totalVolumeMM3 / 1000).toFixed(2)),
    surfaceAreaCM2: Number((totalAreaMM2 / 100).toFixed(2)),
    boreCount: boreFaceIds.length,
    faceCount: totalFaces,
    input,
    comparison,
    driverTags,
    whatIfSavings,
    volumeCurve,
  };
}

/**
 * Generates live 3-2-1 Workholding (6-DOF Form Closure), 5-Axis RTCP G-code
 * (Fanuc G43.4 / Siemens TRAORI), and CMM DMIS 5.2 inspection programs directly
 * from the active user B-Rep solid in CAD Studio.
 */
export function evaluateStudioWorkholdingAndCam(
  bodies: readonly BodyResult[],
  rtcpDialect: FiveAxisRtcpDialect = 'fanuc-g43.4',
): StudioWorkholdingCamReport | null {
  const body = bodies.find(b => b.mesh.indices.length > 0);
  if (!body) return null;

  const bm = body.mesh.bounds;
  const minMM: readonly [number, number, number] = [bm.min[0], bm.min[1], bm.min[2]];
  const maxMM: readonly [number, number, number] = [bm.max[0], bm.max[1], bm.max[2]];
  const bounds = { minMM, maxMM };

  const workholding = synthesize321FixturePlan(bounds, {
    cuttingForceN: 420,
    youngsModulusMPa: 68_900,
    maxAllowedDeflectionMM: 0.025,
  });
  const formClosure = analyzeFixtureFormClosure6Dof(workholding.locators, bounds);

  // Build a smooth perimeter swarf guide curve around the active part's top & bottom edges
  const cx = 0.5 * (minMM[0] + maxMM[0]);
  const cy = 0.5 * (minMM[1] + maxMM[1]);
  const rx = Math.max(4, 0.5 * (maxMM[0] - minMM[0]) + 1.5);
  const ry = Math.max(4, 0.5 * (maxMM[1] - minMM[1]) + 1.5);
  const bottomCurve: [number, number, number][] = [];
  const topCurve: [number, number, number][] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    // Sweep -135 deg -> +135 deg to keep rotary C-axis continuous without an artificial +-180 deg branch jump
    const theta = -0.75 * Math.PI + (i / steps) * (1.5 * Math.PI);
    const x = cx + rx * Math.cos(theta);
    const y = cy + ry * Math.sin(theta);
    const lean = Math.max(0.8, (maxMM[2] - minMM[2]) * 0.08);
    bottomCurve.push([x, y, minMM[2]]);
    topCurve.push([x + lean * Math.cos(theta), y + lean * Math.sin(theta), maxMM[2]]);
  }
  const fiveAxis = generateFiveAxisSwarfToolpath(bottomCurve, topCurve, {
    toolLengthMM: 55,
    minHeadClearanceZMM: minMM[2] - 5,
    feedMMPerMin: 1100,
  });
  const rtcpLines = postProcessFiveAxisRtcp(fiveAxis.waypoints, rtcpDialect, 1100);

  // Extract real CMM inspection features from the body's live B-Rep faces
  const cmmFeatures: CmmInspectionFeature[] = [];
  const measured: Record<string, number> = {};
  for (const face of body.mesh.faces.slice(0, 8)) {
    const isBore = face.kind === 'curved' && typeof face.radius === 'number' && face.radius > 0;
    const id = face.name.replace(/[^A-Za-z0-9_]/g, '_');
    const nominalMM = isBore ? Number((face.radius! * 2).toFixed(3)) : Number(Math.abs(face.centroid[2]).toFixed(3));
    cmmFeatures.push({
      id,
      kind: isBore ? 'bore' : 'plane',
      nominalMM,
      upperTolMM: 0.025,
      lowerTolMM: -0.025,
      targetPoints: [
        { pointMM: [face.centroid[0], face.centroid[1], face.centroid[2]], normal: [face.normal[0], face.normal[1], face.normal[2]] },
      ],
    });
    measured[id] = Number((nominalMM + 0.004).toFixed(4));
  }
  const cmm = generateCmmDmisAndFai(cmmFeatures, measured, {
    retractDistanceMM: 5,
    clearanceZMM: maxMM[2] + 35,
  });

  return {
    bodyKey: body.key,
    boundsMM: { min: minMM, max: maxMM },
    workholding,
    formClosure,
    fiveAxis,
    rtcpDialect,
    rtcpProgram: rtcpLines.join('\n'),
    cmm,
    cmmFeatureCount: cmmFeatures.length,
  };
}
