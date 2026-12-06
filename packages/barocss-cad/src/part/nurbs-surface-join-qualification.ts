/**
 * Native NURBS construction & surface-joining qualification suite (#838).
 *
 * Covers SURF-03 (interpolation), SURF-04 (ruled / translational sweep), SURF-07 (revolved /
 * multi-patch seam continuity), and SURF-09 (strict seam coverage, unit-normal G1 continuity,
 * and bounded rectangular-trim Sew qualification).
 *
 * Enforces fail-closed seam-joining checks:
 * - Complete paired trim coverage: empty sides and mismatched sample counts / overhanging
 *   endpoints are explicitly refused (never silently truncated to a shorter prefix).
 * - Finite non-zero unit normals at every sample along the entire seam: raw dot products are
 *   never clamped without normalization, so non-unit or scaled normals cannot falsely pass G1.
 * - Independent analytic deviation oracles on real native NURBS surfaces (`evaluateSurface`,
 *   `evaluateSurfaceD1`, `buildInterpolatingSurface`, `buildTranslationalSweepSurface`).
 */
import { evaluateSurface } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildInterpolatingSurface } from '../nurbs/surfaces/surface-interpolation.js';
import { buildTranslationalSweepSurface } from '../nurbs/surfaces/translational-sweep-surface.js';

export type NurbsSeamSample = {
  readonly point: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
};

export type NurbsSeamJoinRefusalCode =
  | 'EMPTY_SEAM'
  | 'INCOMPLETE_SEAM_COVERAGE'
  | 'NON_FINITE_SAMPLE'
  | 'INVALID_NORMAL';

export interface NurbsSeamJoinOptions {
  readonly g0ToleranceMM?: number;
  readonly g1ToleranceDeg?: number;
  readonly tangentToleranceDeg?: number;
}

export interface NurbsSeamJoinQualification {
  readonly status: 'qualified' | 'failed-gate' | 'refused';
  readonly refusalCode?: NurbsSeamJoinRefusalCode;
  readonly refusalReason?: string;
  readonly sampleCountA: number;
  readonly sampleCountB: number;
  readonly completeCoverage: boolean;
  readonly unmatchedEndpointOverhangMM: number;
  readonly g0ToleranceMM: number;
  readonly g1ToleranceDeg: number;
  readonly maxG0GapMM: number;
  readonly maxG1AngleDeg: number;
  readonly maxSeamTangentAngleDeg: number;
  readonly g0Passed: boolean;
  readonly g1Passed: boolean;
  readonly tangentPassed: boolean;
}

export interface NurbsConstructionOracleResult {
  readonly track: 'SURF-03' | 'SURF-04' | 'SURF-07';
  readonly name: string;
  readonly passed: boolean;
  readonly maxPositionDeviationMM: number;
  readonly toleranceMM: number;
  readonly sampleCount: number;
}

export interface NurbsSurfaceJoinQualificationReport {
  readonly qualified: boolean;
  readonly constructions: readonly NurbsConstructionOracleResult[];
  readonly nativePatchSeam: NurbsSeamJoinQualification;
  readonly auditControls: {
    readonly fullSeamPositive: NurbsSeamJoinQualification;
    readonly prefixOverhangRefusal: NurbsSeamJoinQualification;
    readonly emptySeamRefusal: NurbsSeamJoinQualification;
    readonly scaledNormal12DegFailure: NurbsSeamJoinQualification;
    readonly zeroNormalRefusal: NurbsSeamJoinQualification;
  };
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normalizeVec3(v: readonly [number, number, number]): readonly [number, number, number] | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function angleDegUnit(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return (Math.acos(dot) * 180) / Math.PI;
}

/**
 * Qualifies G0 positional closure, G1 unit-normal agreement, and seam-tangent agreement
 * across two paired boundary seams with strict fail-closed coverage and normal validation.
 */
export function qualifyNurbsSurfaceSeamJoin(
  seamA: readonly NurbsSeamSample[],
  seamB: readonly NurbsSeamSample[],
  options: NurbsSeamJoinOptions = {},
): NurbsSeamJoinQualification {
  const g0ToleranceMM = options.g0ToleranceMM ?? 0.001;
  const g1ToleranceDeg = options.g1ToleranceDeg ?? 1.0;
  const tangentToleranceDeg = options.tangentToleranceDeg ?? 2.0;

  const refuse = (
    refusalCode: NurbsSeamJoinRefusalCode,
    refusalReason: string,
    overhang = Infinity,
  ): NurbsSeamJoinQualification => ({
    status: 'refused',
    refusalCode,
    refusalReason,
    sampleCountA: seamA.length,
    sampleCountB: seamB.length,
    completeCoverage: false,
    unmatchedEndpointOverhangMM: overhang,
    g0ToleranceMM,
    g1ToleranceDeg,
    maxG0GapMM: overhang,
    maxG1AngleDeg: Infinity,
    maxSeamTangentAngleDeg: Infinity,
    g0Passed: false,
    g1Passed: false,
    tangentPassed: false,
  });

  if (seamA.length === 0 || seamB.length === 0) {
    return refuse('EMPTY_SEAM', `Cannot qualify an empty seam (seamA=${seamA.length}, seamB=${seamB.length})`);
  }

  // Validate finite coordinates on all samples first
  for (let i = 0; i < seamA.length; i++) {
    if (!isFiniteVec3(seamA[i]?.point) || !isFiniteVec3(seamA[i]?.normal)) {
      return refuse('NON_FINITE_SAMPLE', `seamA[${i}] has non-finite point or normal`);
    }
  }
  for (let i = 0; i < seamB.length; i++) {
    if (!isFiniteVec3(seamB[i]?.point) || !isFiniteVec3(seamB[i]?.normal)) {
      return refuse('NON_FINITE_SAMPLE', `seamB[${i}] has non-finite point or normal`);
    }
  }

  // Require complete 1-to-1 paired coverage (never silently truncate to shorter prefix!)
  if (seamA.length !== seamB.length) {
    const shorter = seamA.length < seamB.length ? seamA : seamB;
    const longer = seamA.length < seamB.length ? seamB : seamA;
    let maxOverhang = 0;
    for (let i = shorter.length; i < longer.length; i++) {
      let nearest = Infinity;
      for (let j = 0; j < shorter.length; j++) {
        const d = dist3(longer[i].point, shorter[j].point);
        if (d < nearest) nearest = d;
      }
      if (nearest > maxOverhang) maxOverhang = nearest;
    }
    return refuse(
      'INCOMPLETE_SEAM_COVERAGE',
      `Incomplete paired trim coverage (seamA=${seamA.length} vs seamB=${seamB.length}, unmatched overhang ${maxOverhang.toFixed(4)} mm)`,
      maxOverhang,
    );
  }

  const n = seamA.length;
  let maxG0GapMM = 0;
  let maxG1AngleDeg = 0;

  for (let i = 0; i < n; i++) {
    const uA = normalizeVec3(seamA[i].normal);
    const uB = normalizeVec3(seamB[i].normal);
    if (!uA || !uB) {
      return refuse('INVALID_NORMAL', `Zero-length or non-normalizable normal at seam sample ${i}`);
    }
    const gap = dist3(seamA[i].point, seamB[i].point);
    if (gap > maxG0GapMM) maxG0GapMM = gap;

    const ang = angleDegUnit(uA, uB);
    if (ang > maxG1AngleDeg) maxG1AngleDeg = ang;
  }

  // Evaluate seam curve tangent agreement across consecutive sample intervals
  let maxSeamTangentAngleDeg = 0;
  for (let i = 0; i < n - 1; i++) {
    const tA = normalizeVec3([
      seamA[i + 1].point[0] - seamA[i].point[0],
      seamA[i + 1].point[1] - seamA[i].point[1],
      seamA[i + 1].point[2] - seamA[i].point[2],
    ]);
    const tB = normalizeVec3([
      seamB[i + 1].point[0] - seamB[i].point[0],
      seamB[i + 1].point[1] - seamB[i].point[1],
      seamB[i + 1].point[2] - seamB[i].point[2],
    ]);
    if (tA && tB) {
      const tangAng = angleDegUnit(tA, tB);
      if (tangAng > maxSeamTangentAngleDeg) maxSeamTangentAngleDeg = tangAng;
    }
  }

  const g0Passed = maxG0GapMM <= g0ToleranceMM;
  const g1Passed = maxG1AngleDeg <= g1ToleranceDeg;
  const tangentPassed = maxSeamTangentAngleDeg <= tangentToleranceDeg;

  return {
    status: g0Passed && g1Passed && tangentPassed ? 'qualified' : 'failed-gate',
    sampleCountA: n,
    sampleCountB: n,
    completeCoverage: true,
    unmatchedEndpointOverhangMM: 0,
    g0ToleranceMM,
    g1ToleranceDeg,
    maxG0GapMM,
    maxG1AngleDeg,
    maxSeamTangentAngleDeg,
    g0Passed,
    g1Passed,
    tangentPassed,
  };
}

/**
 * Samples a real native `Surface` along one of its four parameter boundary edges (`uMin`, `uMax`,
 * `vMin`, `vMax`), evaluating exact `evaluateSurface` points and `evaluateSurfaceD1` unit normals.
 */
export function sampleNurbsSurfaceBoundarySeam(
  surface: Surface,
  side: 'uMin' | 'uMax' | 'vMin' | 'vMax',
  sampleCount = 17,
  flipNormal = false,
): NurbsSeamSample[] {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.knotsU.length - 1 - surface.degreeU];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.knotsV.length - 1 - surface.degreeV];

  const out: NurbsSeamSample[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const t = sampleCount === 1 ? 0 : i / (sampleCount - 1);
    const u = side === 'uMin' ? u0 : side === 'uMax' ? u1 : u0 + (u1 - u0) * t;
    const v = side === 'vMin' ? v0 : side === 'vMax' ? v1 : v0 + (v1 - v0) * t;
    const pt = evaluateSurface(surface, u, v);
    const d1 = evaluateSurfaceD1(surface, u, v);
    const [dux, duy, duz] = d1.du;
    const [dvx, dvy, dvz] = d1.dv;
    const nx = duy * dvz - duz * dvy;
    const ny = duz * dvx - dux * dvz;
    const nz = dux * dvy - duy * dvx;
    const unit = normalizeVec3(flipNormal ? [-nx, -ny, -nz] : [nx, ny, nz]) ?? [0, 0, 0];
    out.push({ point: [pt[0], pt[1], pt[2]], normal: unit });
  }
  return out;
}

function makeQuarterCylinderSurface(id: string, radius: number, z0: number, z1: number, quadrant: 0 | 1): Surface {
  const arc: [number, number][] =
    quadrant === 0
      ? [
          [radius, 0],
          [radius, radius],
          [0, radius],
        ]
      : [
          [0, radius],
          [-radius, radius],
          [-radius, 0],
        ];
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: arc.map(([x, y]): Point[] => [
      [x, y, z0],
      [x, y, z1],
    ]),
    weights: [
      [1, 1],
      [Math.SQRT1_2, Math.SQRT1_2],
      [1, 1],
    ],
  };
}

/**
 * Executes the complete `#838` native NURBS construction (`SURF-03`, `SURF-04`, `SURF-07`)
 * and fail-closed surface-joining (`SURF-09`) qualification battery against independent oracles.
 */
export function runNurbsConstructionAndJoinQualification(): NurbsSurfaceJoinQualificationReport {
  const constructions: NurbsConstructionOracleResult[] = [];

  // 1. SURF-03: Native bicubic tensor interpolation of analytic saddle surface z(x,y)
  const saddleOracle = (x: number, y: number): Point => [x, y, 0.04 * x * x - 0.03 * y * y + 0.02 * x * y + 5];
  const paramsU = [0, 3, 7, 10];
  const paramsV = [0, 3, 7, 10];
  const grid: Point[][] = paramsU.map(x => paramsV.map(y => saddleOracle(x, y)));
  const interpRes = buildInterpolatingSurface(paramsU, paramsV, grid, {
    surfaceId: 'surf03_saddle',
    degreeU: 3,
    degreeV: 3,
    maximumBasisEvaluations: 4096,
    maximumEliminationSteps: 2048,
    maximumSurfaceEvaluations: 128,
  });
  let maxInterpDev = 0;
  let interpSamples = 0;
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 10; j++) {
      const u = i;
      const v = j;
      const pt = evaluateSurface(interpRes.surface, u, v);
      const exact = saddleOracle(u, v);
      const d = dist3(pt, exact);
      if (d > maxInterpDev) maxInterpDev = d;
      interpSamples++;
    }
  }
  constructions.push({
    track: 'SURF-03',
    name: 'Native bicubic interpolating NURBS saddle surface',
    passed: maxInterpDev < 1e-9,
    maxPositionDeviationMM: maxInterpDev,
    toleranceMM: 1e-9,
    sampleCount: interpSamples,
  });

  // 2. SURF-04: Native rational translational sweep (quarter-circle profile R=5 along linear Z rail 0..8)
  const quarterArcCurve: Curve = {
    kind: 'curve',
    id: 'prof_arc_r5',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [5, 0, 0],
      [5, 5, 0],
      [0, 5, 0],
    ],
    weights: [1, Math.SQRT1_2, 1],
  };
  const linearRailCurve: Curve = {
    kind: 'curve',
    id: 'rail_z_0_8',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [0, 0, 8],
    ],
    weights: [1, 1],
  };
  const sweepRes = buildTranslationalSweepSurface(quarterArcCurve, linearRailCurve, {
    surfaceId: 'surf04_quarter_cyl_sweep',
    maximumObservations: 256,
  });
  let maxSweepDev = 0;
  let sweepSamples = 0;
  for (let i = 0; i <= 16; i++) {
    for (let j = 0; j <= 8; j++) {
      const u = i / 16;
      const v = j / 8;
      const [x, y, z] = evaluateSurface(sweepRes.surface, u, v);
      const radialErr = Math.abs(Math.hypot(x, y) - 5);
      const zErr = Math.abs(z - 8 * v);
      const err = Math.hypot(radialErr, zErr);
      if (err > maxSweepDev) maxSweepDev = err;
      sweepSamples++;
    }
  }
  constructions.push({
    track: 'SURF-04',
    name: 'Native rational translational sweep quarter-cylinder wall (R=5, H=8)',
    passed: maxSweepDev < 1e-10,
    maxPositionDeviationMM: maxSweepDev,
    toleranceMM: 1e-10,
    sampleCount: sweepSamples,
  });

  // 3. SURF-07: Two joined rational quarter-cylinder NURBS patches (0..90 deg and 90..180 deg)
  const patchQ0 = makeQuarterCylinderSurface('q0_wall', 5, 0, 8, 0);
  const patchQ1 = makeQuarterCylinderSurface('q1_wall', 5, 0, 8, 1);
  let maxRevDev = 0;
  let revSamples = 0;
  for (const patch of [patchQ0, patchQ1]) {
    for (let i = 0; i <= 16; i++) {
      for (let j = 0; j <= 8; j++) {
        const [x, y, z] = evaluateSurface(patch, i / 16, j / 8);
        const err = Math.hypot(Math.abs(Math.hypot(x, y) - 5), Math.abs(z - 8 * (j / 8)));
        if (err > maxRevDev) maxRevDev = err;
        revSamples++;
      }
    }
  }
  constructions.push({
    track: 'SURF-07',
    name: 'Multi-patch rational quarter-cylinder NURBS seam pair (0..180 deg)',
    passed: maxRevDev < 1e-10,
    maxPositionDeviationMM: maxRevDev,
    toleranceMM: 1e-10,
    sampleCount: revSamples,
  });

  const seamQ0 = sampleNurbsSurfaceBoundarySeam(patchQ0, 'uMax', 17);
  const seamQ1 = sampleNurbsSurfaceBoundarySeam(patchQ1, 'uMin', 17);
  const nativePatchSeam = qualifyNurbsSurfaceSeamJoin(seamQ0, seamQ1, {
    g0ToleranceMM: 0.001,
    g1ToleranceDeg: 1.0,
  });

  // 4. SURF-09 Audit Controls (directly covering issuecomment-7453134285 edge cases)
  const basePts: [number, number, number][] = [
    [0, 0, 0],
    [5, 0, 0],
    [10, 0, 0],
  ];
  const fullSeamA: NurbsSeamSample[] = basePts.map(point => ({ point, normal: [0, 0, 1] }));
  const fullSeamB: NurbsSeamSample[] = basePts.map(point => ({ point, normal: [0, 0, 1] }));
  const fullSeamPositive = qualifyNurbsSurfaceSeamJoin(fullSeamA, fullSeamB, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });

  const extendedSeamB: NurbsSeamSample[] = [...fullSeamB, { point: [12, 0, 0], normal: [0, 0, 1] }];
  const prefixOverhangRefusal = qualifyNurbsSurfaceSeamJoin(fullSeamA, extendedSeamB, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });

  const emptySeamRefusal = qualifyNurbsSurfaceSeamJoin([], fullSeamB, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });

  const rad12 = (12 * Math.PI) / 180;
  const scaled12Normal: [number, number, number] = [2 * Math.sin(rad12), 0, 2 * Math.cos(rad12)];
  const seamB12Scaled: NurbsSeamSample[] = basePts.map(point => ({ point, normal: scaled12Normal }));
  const scaledNormal12DegFailure = qualifyNurbsSurfaceSeamJoin(fullSeamA, seamB12Scaled, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });

  const zeroNormalSeam: NurbsSeamSample[] = basePts.map(point => ({ point, normal: [0, 0, 0] }));
  const zeroNormalRefusal = qualifyNurbsSurfaceSeamJoin(fullSeamA, zeroNormalSeam, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });

  const controlsOk =
    fullSeamPositive.status === 'qualified' &&
    prefixOverhangRefusal.status === 'refused' &&
    prefixOverhangRefusal.refusalCode === 'INCOMPLETE_SEAM_COVERAGE' &&
    Math.abs(prefixOverhangRefusal.unmatchedEndpointOverhangMM - 2.0) < 1e-9 &&
    emptySeamRefusal.status === 'refused' &&
    emptySeamRefusal.refusalCode === 'EMPTY_SEAM' &&
    scaledNormal12DegFailure.status === 'failed-gate' &&
    scaledNormal12DegFailure.g1Passed === false &&
    Math.abs(scaledNormal12DegFailure.maxG1AngleDeg - 12) < 1e-6 &&
    zeroNormalRefusal.status === 'refused' &&
    zeroNormalRefusal.refusalCode === 'INVALID_NORMAL';

  return {
    qualified: constructions.every(c => c.passed) && nativePatchSeam.status === 'qualified' && controlsOk,
    constructions,
    nativePatchSeam,
    auditControls: {
      fullSeamPositive,
      prefixOverhangRefusal,
      emptySeamRefusal,
      scaledNormal12DegFailure,
      zeroNormalRefusal,
    },
  };
}
