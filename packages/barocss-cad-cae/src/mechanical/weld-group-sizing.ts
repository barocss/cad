// Wave 9 Item 4 (#2295): AWS D1.1 / Blodgett / Shigley Fillet Weld Group Throat Stress
// & Minimum Leg Sizing Engine.
//
// Treats arbitrary planar fillet weld patterns (C-channel, rectangular box, L-bracket, parallel seams,
// gusset seams) as unit-throat line elements and resolves arbitrary 3D eccentric forces and moments
// into primary direct shear, in-plane torsional shear, and out-of-plane (including unsymmetric) bending
// force flows on the effective 45-deg weld throat.

import { assertAllFiniteFields, assertOwnKey, assertPositive } from '../internal/validation.js';

export type AwsWeldElectrodeId =
  | 'E60XX'
  | 'E70XX'
  | 'E80XX'
  | 'E90XX'
  | 'E100XX'
  | 'E110XX'
  | 'E120XX';

export interface AwsWeldElectrodeSpec {
  readonly id: AwsWeldElectrodeId;
  readonly name: string;
  /** Minimum weld metal ultimate tensile strength Sut (MPa). */
  readonly tensileStrengthMPa: number;
  /** Minimum weld metal yield strength Sy (MPa). */
  readonly yieldStrengthMPa: number;
  /** AWS D1.1 allowable shear stress on effective throat = 0.30 * Sut (MPa). */
  readonly awsAllowableShearMPa: number;
}

/**
 * AWS D1.1 / AISC structural fillet weld electrode strength table (SI metric MPa).
 */
export const AWS_WELD_ELECTRODES: Readonly<Record<AwsWeldElectrodeId, AwsWeldElectrodeSpec>> = {
  E60XX: {
    id: 'E60XX',
    name: 'AWS E60XX (60 ksi)',
    tensileStrengthMPa: 427,
    yieldStrengthMPa: 345,
    awsAllowableShearMPa: 0.30 * 427,
  },
  E70XX: {
    id: 'E70XX',
    name: 'AWS E70XX (70 ksi)',
    tensileStrengthMPa: 482,
    yieldStrengthMPa: 393,
    awsAllowableShearMPa: 0.30 * 482,
  },
  E80XX: {
    id: 'E80XX',
    name: 'AWS E80XX (80 ksi)',
    tensileStrengthMPa: 551,
    yieldStrengthMPa: 462,
    awsAllowableShearMPa: 0.30 * 551,
  },
  E90XX: {
    id: 'E90XX',
    name: 'AWS E90XX (90 ksi)',
    tensileStrengthMPa: 620,
    yieldStrengthMPa: 531,
    awsAllowableShearMPa: 0.30 * 620,
  },
  E100XX: {
    id: 'E100XX',
    name: 'AWS E100XX (100 ksi)',
    tensileStrengthMPa: 689,
    yieldStrengthMPa: 600,
    awsAllowableShearMPa: 0.30 * 689,
  },
  E110XX: {
    id: 'E110XX',
    name: 'AWS E110XX (110 ksi)',
    tensileStrengthMPa: 758,
    yieldStrengthMPa: 669,
    awsAllowableShearMPa: 0.30 * 758,
  },
  E120XX: {
    id: 'E120XX',
    name: 'AWS E120XX (120 ksi)',
    tensileStrengthMPa: 827,
    yieldStrengthMPa: 738,
    awsAllowableShearMPa: 0.30 * 827,
  },
};

export interface WeldLineSegmentSpec {
  readonly id?: string;
  /** Segment start point [x, y] in the XY weld plane (mm). */
  readonly startMM: readonly [number, number];
  /** Segment end point [x, y] in the XY weld plane (mm). */
  readonly endMM: readonly [number, number];
}

export interface FilletWeldGroupSpec {
  /** Planar weld line segments in the XY weld plane (Z = 0). */
  readonly segments: readonly WeldLineSegmentSpec[];
  /** Fillet weld leg size h in mm (effective throat te = 0.7071 * h). */
  readonly legSizeMM: number;
  /** AWS electrode grade (default: 'E70XX'). */
  readonly electrode?: AwsWeldElectrodeId | AwsWeldElectrodeSpec;
  /** Applied 3D force vector [Fx, Fy, Fz] in N. */
  readonly appliedForceN: readonly [number, number, number];
  /** 3D point of force application [Px, Py, Pz] in mm (weld plane is Z = 0). */
  readonly applicationPointMM: readonly [number, number, number];
  /** Optional pure applied 3D moment [Mx, My, Mz] in N*m (right-hand rule). */
  readonly appliedMomentNm?: readonly [number, number, number];
  /** Effective throat-to-leg ratio (default: Math.SQRT1_2 = 0.70710678 for equal-leg 45-deg fillet). */
  readonly throatRatio?: number;
  /** Target AWS allowable safety factor for minimum leg sizing (default: 1.0). */
  readonly targetAwsSafetyFactor?: number;
}

export interface WeldSegmentStressResult {
  readonly id: string;
  readonly startMM: readonly [number, number];
  readonly endMM: readonly [number, number];
  readonly lengthMM: number;
  /** Unit-throat force flow vector [qx, qy, qz] (N/mm) at start and end points. */
  readonly startFlowNPerMM: readonly [number, number, number];
  readonly endFlowNPerMM: readonly [number, number, number];
  /** Peak resultant unit-throat force flow (N/mm) along this segment. */
  readonly maxForceFlowNPerMM: number;
  /** Peak effective throat shear stress tau = q_max / te (MPa) along this segment. */
  readonly maxThroatStressMPa: number;
  /** Location [x, y] in mm where peak stress occurs on this segment. */
  readonly criticalPointMM: readonly [number, number];
}

export interface FilletWeldGroupResult {
  readonly electrodeId: string;
  readonly legSizeMM: number;
  readonly effectiveThroatMM: number;
  /** Unit-throat section properties of the weld line group (Blodgett method). */
  readonly section: {
    /** Total weld length = unit throat area Au (mm). */
    readonly totalWeldLengthMM: number;
    /** Effective throat area A_eff = te * Au (mm^2). */
    readonly effectiveThroatAreaMM2: number;
    /** Centroid [xc, yc] in mm. */
    readonly centroidMM: readonly [number, number];
    /** Unit second moments of area about centroidal X, Y axes (mm^3). */
    readonly IxuMM3: number;
    readonly IyuMM3: number;
    readonly IxyuMM3: number;
    /** Unit polar moment of area Ju = Ixu + Iyu (mm^3). */
    readonly JuMM3: number;
  };
  /** Total resolved moments [Mcx, Mcy, Mcz] about the weld group centroid (N*mm). */
  readonly centroidMomentNmm: readonly [number, number, number];
  /** Per-segment endpoint flows and peak throat stresses. */
  readonly segments: readonly WeldSegmentStressResult[];
  /** Critical (most heavily stressed) segment ID & 2D coordinate. */
  readonly criticalSegmentId: string;
  readonly criticalPointMM: readonly [number, number];
  /** Maximum unit-throat force flow q_max (N/mm). */
  readonly maxForceFlowNPerMM: number;
  /** Maximum throat shear stress tau_max = q_max / te (MPa). */
  readonly maxThroatStressMPa: number;
  /** AWS D1.1 allowable throat shear stress (MPa). */
  readonly awsAllowableShearMPa: number;
  /** Safety factor against AWS D1.1 allowable stress = awsAllowable / tau_max. */
  readonly awsSafetyFactor: number;
  /** Safety factor against von Mises weld metal shear yield = (0.577 * Sy) / tau_max. */
  readonly yieldSafetyFactor: number;
  /** Exact minimum required equal-leg fillet size h_min (mm) to achieve targetAwsSafetyFactor. */
  readonly requiredMinLegSizeMM: number;
  /** True if legSizeMM meets targetAwsSafetyFactor. */
  readonly passesAwsCheck: boolean;
  /** Exact Gauss-Legendre static equilibrium verification residuals over the weld line group. */
  readonly equilibriumResidual: {
    readonly forceN: number;
    readonly momentNmm: number;
  };
}

function resolveElectrode(e?: AwsWeldElectrodeId | AwsWeldElectrodeSpec): AwsWeldElectrodeSpec {
  if (!e) return AWS_WELD_ELECTRODES.E70XX;
  return typeof e === 'string' ? assertOwnKey(AWS_WELD_ELECTRODES, e, 'electrode') : e;
}

/**
 * Convenience builder for a 4-sided rectangular closed-box weld pattern centered at (0, 0).
 */
export function buildBoxWeldPattern(widthMM: number, heightMM: number): readonly WeldLineSegmentSpec[] {
  assertPositive(widthMM, 'widthMM');
  assertPositive(heightMM, 'heightMM');
  const hx = widthMM * 0.5;
  const hy = heightMM * 0.5;
  return [
    { id: 'bottom', startMM: [-hx, -hy], endMM: [hx, -hy] },
    { id: 'right', startMM: [hx, -hy], endMM: [hx, hy] },
    { id: 'top', startMM: [hx, hy], endMM: [-hx, hy] },
    { id: 'left', startMM: [-hx, hy], endMM: [-hx, -hy] },
  ];
}

/**
 * Convenience builder for a 3-sided C-channel bracket weld pattern (vertical spine at x=0,
 * top/bottom horizontal flanges extending to +flangeWidthMM).
 */
export function buildCChannelWeldPattern(
  flangeWidthMM: number,
  heightMM: number,
): readonly WeldLineSegmentSpec[] {
  assertPositive(flangeWidthMM, 'flangeWidthMM');
  assertPositive(heightMM, 'heightMM');
  const hy = heightMM * 0.5;
  return [
    { id: 'top-flange', startMM: [0, hy], endMM: [flangeWidthMM, hy] },
    { id: 'vertical-spine', startMM: [0, -hy], endMM: [0, hy] },
    { id: 'bottom-flange', startMM: [0, -hy], endMM: [flangeWidthMM, -hy] },
  ];
}

/**
 * Convenience builder for two symmetric parallel weld seams separated by `spacingMM`.
 */
export function buildParallelWeldPattern(
  lengthMM: number,
  spacingMM: number,
): readonly WeldLineSegmentSpec[] {
  assertPositive(lengthMM, 'lengthMM');
  assertPositive(spacingMM, 'spacingMM');
  const hl = lengthMM * 0.5;
  const hs = spacingMM * 0.5;
  return [
    { id: 'bottom-seam', startMM: [-hl, -hs], endMM: [hl, -hs] },
    { id: 'top-seam', startMM: [-hl, hs], endMM: [hl, hs] },
  ];
}

/**
 * Evaluates a planar fillet weld group under arbitrary 3D eccentric forces and moments
 * using the Blodgett / Shigley unit-throat line method and AWS D1.1 allowable stresses.
 */
export function analyzeFilletWeldGroup(spec: FilletWeldGroupSpec): FilletWeldGroupResult {
  assertAllFiniteFields(spec, 'analyzeFilletWeldGroup');
  if (spec.segments.length === 0) {
    throw new Error('FilletWeldGroupSpec requires at least one weld line segment.');
  }
  if (!(spec.legSizeMM > 0)) {
    throw new Error('Fillet weld legSizeMM must be positive.');
  }

  const electrode = resolveElectrode(spec.electrode);
  const throatRatio = spec.throatRatio ?? Math.SQRT1_2;
  const te = spec.legSizeMM * throatRatio;
  const targetAwsSF = Math.max(0.1, spec.targetAwsSafetyFactor ?? 1.0);

  // 1. Unit-throat area Au and centroid (xc, yc)
  interface SegGeom {
    readonly id: string;
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly xm: number;
    readonly ym: number;
    readonly dx: number;
    readonly dy: number;
    readonly len: number;
  }
  const geoms: SegGeom[] = [];
  let Au = 0;
  let sumLx = 0;
  let sumLy = 0;

  for (let i = 0; i < spec.segments.length; i++) {
    const s = spec.segments[i];
    const [x1, y1] = s.startMM;
    const [x2, y2] = s.endMM;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-9)) {
      throw new Error(`Weld segment ${s.id ?? i} has zero length.`);
    }
    const xm = 0.5 * (x1 + x2);
    const ym = 0.5 * (y1 + y2);
    Au += len;
    sumLx += len * xm;
    sumLy += len * ym;
    geoms.push({ id: s.id ?? `weld_${i + 1}`, x1, y1, x2, y2, xm, ym, dx, dy, len });
  }

  const xc = sumLx / Au;
  const yc = sumLy / Au;

  // 2. Exact unit second moments of area about centroid (parallel axis + own-axis line integral)
  let Ixu = 0;
  let Iyu = 0;
  let Ixyu = 0;
  for (const g of geoms) {
    const rx = g.xm - xc;
    const ry = g.ym - yc;
    Ixu += (g.len * g.dy * g.dy) / 12 + g.len * ry * ry;
    Iyu += (g.len * g.dx * g.dx) / 12 + g.len * rx * rx;
    Ixyu += (g.len * g.dx * g.dy) / 12 + g.len * rx * ry;
  }
  const Ju = Ixu + Iyu;

  // 3. Resolve total 3D force & moment at weld group centroid [xc, yc, 0]
  const [Fx, Fy, Fz] = spec.appliedForceN;
  const [Px, Py, Pz] = spec.applicationPointMM;
  const [MxApp, MyApp, MzApp] = spec.appliedMomentNm ?? [0, 0, 0];

  const rpx = Px - xc;
  const rpy = Py - yc;
  const rpz = Pz;
  // M_c = r_p x F + M_app (converted to N*mm)
  const Mcx = rpy * Fz - rpz * Fy + MxApp * 1000;
  const Mcy = rpz * Fx - rpx * Fz + MyApp * 1000;
  const Mcz = rpx * Fy - rpy * Fx + MzApp * 1000;

  // 4. Unsymmetric out-of-plane bending coefficients qz_bend(x', y') = aBend * x' + bBend * y'
  // Satisfying integral(y' * qz) = Mcx and integral(-x' * qz) = Mcy
  const detI = Ixu * Iyu - Ixyu * Ixyu;
  let aBend = 0;
  let bBend = 0;
  if (Math.abs(detI) > 1e-12) {
    aBend = (-Mcy * Ixu - Mcx * Ixyu) / detI;
    bBend = (Mcx * Iyu + Mcy * Ixyu) / detI;
  } else if (Ju > 1e-12) {
    // Degenerate single collinear weld line (#4340): determine unit direction u = (ux, uy) along the weld line
    // (where I_u = 0 and I_perp = Ju) so bending moment is projected accurately at any angle without double-counting.
    const ux = Iyu >= Ixu
      ? Math.sqrt(Math.max(0, Iyu / Ju))
      : (Ixyu >= 0 ? Math.sqrt(Math.max(0, Iyu / Ju)) : -Math.sqrt(Math.max(0, Iyu / Ju)));
    const uy = Iyu >= Ixu
      ? (Ixyu >= 0 ? Math.sqrt(Math.max(0, Ixu / Ju)) : -Math.sqrt(Math.max(0, Ixu / Ju)))
      : Math.sqrt(Math.max(0, Ixu / Ju));
    // Moment component along the collinear weld line axis (cannot be resisted: I_parallel = 0).
    const mParallel = Mcx * ux + Mcy * uy;
    const mPerp = -Mcy * ux + Mcx * uy;
    const mTol = 1e-6 * Math.max(1, Math.hypot(Mcx, Mcy));
    if (Math.abs(mParallel) > mTol) {
      throw new RangeError(
        `Collinear fillet weld group is structurally unstable under out-of-plane moment about its weld axis (|M_parallel| = ${Math.abs(mParallel).toFixed(3)} N*mm, I_axis = 0).`,
      );
    }
    aBend = (mPerp / Ju) * ux;
    bBend = (mPerp / Ju) * uy;
  }

  // Unit-throat force flow vector [qx, qy, qz] (N/mm) at any weld point (x, y)
  const flowAt = (x: number, y: number): [number, number, number] => {
    const rx = x - xc;
    const ry = y - yc;
    const qx = Fx / Au + (Ju > 1e-12 ? (-Mcz * ry) / Ju : 0);
    const qy = Fy / Au + (Ju > 1e-12 ? (Mcz * rx) / Ju : 0);
    const qz = Fz / Au + aBend * rx + bBend * ry;
    return [qx, qy, qz];
  };

  // 5. Evaluate every segment (since q is linear along every straight segment, ||q||^2 is convex
  //    and achieves its maximum at one of the two segment endpoints!)
  const segResults: WeldSegmentStressResult[] = [];
  let maxQ = 0;
  let criticalSegmentId = geoms[0].id;
  let criticalPointMM: [number, number] = [geoms[0].x1, geoms[0].y1];

  // 2-point Gauss-Legendre quadrature over every segment to verify exact static equilibrium
  const gp = [-1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  let intFx = 0, intFy = 0, intFz = 0;
  let intMx = 0, intMy = 0, intMz = 0;

  for (const g of geoms) {
    const fStart = flowAt(g.x1, g.y1);
    const fEnd = flowAt(g.x2, g.y2);
    const qStart = Math.hypot(fStart[0], fStart[1], fStart[2]);
    const qEnd = Math.hypot(fEnd[0], fEnd[1], fEnd[2]);
    const isEndMax = qEnd > qStart;
    const segMaxQ = isEndMax ? qEnd : qStart;
    const segCritPt: [number, number] = isEndMax ? [g.x2, g.y2] : [g.x1, g.y1];

    if (segMaxQ > maxQ) {
      maxQ = segMaxQ;
      criticalSegmentId = g.id;
      criticalPointMM = segCritPt;
    }

    segResults.push({
      id: g.id,
      startMM: [g.x1, g.y1],
      endMM: [g.x2, g.y2],
      lengthMM: g.len,
      startFlowNPerMM: fStart,
      endFlowNPerMM: fEnd,
      maxForceFlowNPerMM: segMaxQ,
      maxThroatStressMPa: segMaxQ / te,
      criticalPointMM: segCritPt,
    });

    // Integrate force and moment over segment with exact 2-point Gauss quadrature
    const halfL = g.len * 0.5;
    for (const xi of gp) {
      const u = 0.5 * (1 + xi);
      const px = g.x1 + u * g.dx;
      const py = g.y1 + u * g.dy;
      const [qx, qy, qz] = flowAt(px, py);
      const rx = px - xc;
      const ry = py - yc;
      intFx += halfL * qx;
      intFy += halfL * qy;
      intFz += halfL * qz;
      intMx += halfL * (ry * qz);
      intMy += halfL * (-rx * qz);
      intMz += halfL * (rx * qy - ry * qx);
    }
  }

  const maxThroatStressMPa = maxQ / te;
  const awsAllow = electrode.awsAllowableShearMPa;
  const awsSafetyFactor = maxThroatStressMPa > 1e-12 ? awsAllow / maxThroatStressMPa : Infinity;
  const shearYieldMPa = 0.5773502691896257 * electrode.yieldStrengthMPa;
  const yieldSafetyFactor = maxThroatStressMPa > 1e-12 ? shearYieldMPa / maxThroatStressMPa : Infinity;
  const requiredMinLegSizeMM = (maxQ * targetAwsSF) / (throatRatio * awsAllow);

  return {
    electrodeId: electrode.id,
    legSizeMM: spec.legSizeMM,
    effectiveThroatMM: te,
    section: {
      totalWeldLengthMM: Au,
      effectiveThroatAreaMM2: Au * te,
      centroidMM: [xc, yc],
      IxuMM3: Ixu,
      IyuMM3: Iyu,
      IxyuMM3: Ixyu,
      JuMM3: Ju,
    },
    centroidMomentNmm: [Mcx, Mcy, Mcz],
    segments: segResults,
    criticalSegmentId,
    criticalPointMM,
    maxForceFlowNPerMM: maxQ,
    maxThroatStressMPa,
    awsAllowableShearMPa: awsAllow,
    awsSafetyFactor,
    yieldSafetyFactor,
    requiredMinLegSizeMM,
    passesAwsCheck: awsSafetyFactor >= targetAwsSF - 1e-9,
    equilibriumResidual: {
      forceN: Math.hypot(intFx - Fx, intFy - Fy, intFz - Fz),
      momentNmm: Math.hypot(intMx - Mcx, intMy - Mcy, intMz - Mcz),
    },
  };
}
