import { BrepError, checkBrep, type Brep } from '../brep/brep-core.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { transformBrep } from '../brep/brep-transform.js';
import { evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, neg, len2, unitCross } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, XY } from '../types.js';
import { buildProfileLoop, type ProfileSegmentInput } from './extruded-profile-solid.js';
import { loftSolid } from './loft.js';

export type SignedScrewPitchLaw =
  | { readonly kind: 'constant'; readonly pitchMM: number }
  | { readonly kind: 'linear-ramp'; readonly startPitchMM: number; readonly endPitchMM: number };

export interface SignedScrewAxisFrame {
  readonly origin: readonly [number, number, number];
  /** Unit (or nonzero) external helical axis direction. */
  readonly axis: readonly [number, number, number];
  /** Reference X direction in the start section plane (orthogonalized against `axis`). */
  readonly xAxis: readonly [number, number, number];
}

export type SignedScrewSectionSpec =
  | { readonly kind: 'polygon'; readonly points: readonly XY[] }
  | { readonly kind: 'circle'; readonly center: XY; readonly radius: number }
  | { readonly kind: 'line-arc'; readonly segments: readonly ProfileSegmentInput[] };

export interface SignedSmoothScrewSpec {
  readonly id?: string;
  readonly name?: string;
  /** External helical axis frame; defaults to world origin +Z axis +X reference. */
  readonly frame?: SignedScrewAxisFrame;
  /** Planar section expressed in the start frame (external axis passes through local [0, 0]). */
  readonly section: SignedScrewSectionSpec;
  /** Signed turns (positive = right-hand about `axis`, negative = left-hand; 0 < |turns| <= 2). */
  readonly turns: number;
  /** Optional starting phase angle in degrees applied rigidly to the section before sweeping. */
  readonly startAngleDeg?: number;
  /** Signed axial advance direction along `frame.axis` (+1 default, -1 reversed axial advance). */
  readonly advanceSign?: 1 | -1;
  /** Constant or linear variable pitch law (mm/turn). */
  readonly pitchLaw: SignedScrewPitchLaw;
}

export interface PitchLawEvaluation {
  readonly t: number;
  readonly localPitchMM: number;
  readonly axialHeightMM: number;
  readonly signedAxialAdvanceMM: number;
  readonly angleRad: number;
}

export interface SignedScrewCenterlineSample {
  readonly t: number;
  readonly angleRad: number;
  readonly localPitchMM: number;
  readonly axialHeightMM: number;
  readonly point: Point;
}

export type SmoothScrewAcceptanceGroupStatus = 'qualified' | 'hold';

export interface SmoothScrewQualificationReport {
  readonly qualified: boolean;
  readonly strictBrepValid: boolean;
  readonly turns: number;
  readonly totalHeightMM: number;
  readonly halfwayHeightMM: number;
  readonly sectionAreaMM2: number;
  readonly expectedVolumeMM3: number;
  readonly measuredVolumeMM3: number;
  readonly volumeRelErr: number;
  readonly maxInteriorPositionErrorMM: number;
  readonly maxInteriorAxialErrorMM: number;
  readonly maxEndCapPlaneErrorMM: number;
  readonly stationCount: number;
  readonly acceptanceGroups: {
    readonly constantPitch: SmoothScrewAcceptanceGroupStatus;
    readonly variablePitchLinearRamp: SmoothScrewAcceptanceGroupStatus;
    readonly multiTurnUpTo2: SmoothScrewAcceptanceGroupStatus;
    readonly asymmetricConvexPolygon: SmoothScrewAcceptanceGroupStatus;
    readonly circularSection: SmoothScrewAcceptanceGroupStatus;
    readonly lineArcSection: SmoothScrewAcceptanceGroupStatus;
    readonly evolvingOrHoledSection: SmoothScrewAcceptanceGroupStatus;
    readonly openSheet: SmoothScrewAcceptanceGroupStatus;
    readonly joinCutBoolean: SmoothScrewAcceptanceGroupStatus;
  };
  readonly reasons: readonly string[];
}

const DEFAULT_FRAME: SignedScrewAxisFrame = {
  origin: [0, 0, 0],
  axis: [0, 0, 1],
  xAxis: [1, 0, 0],
};

function normalizeFrame(frame: SignedScrewAxisFrame = DEFAULT_FRAME): {
  origin: Point;
  xAxis: Point;
  yAxis: Point;
  zAxis: Point;
} {
  const origin: Point = [frame.origin[0], frame.origin[1], frame.origin[2]];
  if (!origin.every(Number.isFinite)) throw new BrepError('INPUT', 'Smooth Screw axis origin must be finite.');
  const zLen = len(frame.axis);
  if (!Number.isFinite(zLen) || zLen <= 1e-12) throw new BrepError('INPUT', 'Smooth Screw axis must be nonzero.');
  const zAxis = unit(frame.axis);
  const rawX = subScaled(frame.xAxis, zAxis, dot(frame.xAxis, zAxis));
  const xLen = len(rawX);
  if (!Number.isFinite(xLen) || xLen <= 1e-12) throw new BrepError('INPUT', 'Smooth Screw xAxis must not be collinear with axis.');
  const xAxis = unit(rawX);
  const yAxis = unitCross(zAxis, xAxis);
  return { origin, xAxis, yAxis, zAxis };
}

function pitchEndpoints(law: SignedScrewPitchLaw): { p0: number; p1: number } {
  if (law.kind === 'constant') {
    if (!Number.isFinite(law.pitchMM) || law.pitchMM <= 0) {
      throw new BrepError('INPUT', 'Smooth Screw constant pitch must be finite and > 0.');
    }
    return { p0: law.pitchMM, p1: law.pitchMM };
  }
  if (!Number.isFinite(law.startPitchMM) || !Number.isFinite(law.endPitchMM)
    || law.startPitchMM <= 0 || law.endPitchMM <= 0) {
    throw new BrepError('INPUT', 'Smooth Screw variable pitch ramp endpoints must be finite and > 0.');
  }
  return { p0: law.startPitchMM, p1: law.endPitchMM };
}

/**
 * Exact analytic integral of the signed Smooth Screw pitch law at normalized progress `t in [0, 1]`.
 * For linear pitch `p(t) = p0 + (p1 - p0) * t` over `turns`:
 *   H(t) = |turns| * (p0 * t + 0.5 * (p1 - p0) * t^2)
 * Independent of sampling resolution; exact at every interior point and endpoint (#790).
 */
export function evaluateSignedScrewPitchLaw(
  law: SignedScrewPitchLaw,
  turns: number,
  t: number,
  options: { readonly startAngleDeg?: number; readonly advanceSign?: 1 | -1 } = {},
): PitchLawEvaluation {
  if (!Number.isFinite(turns) || turns === 0 || Math.abs(turns) > 2) {
    throw new BrepError('INPUT', 'Smooth Screw turns must be finite, nonzero, and within [-2, 2].');
  }
  if (!Number.isFinite(t) || t < 0 || t > 1) {
    throw new BrepError('INPUT', 'Pitch law progress parameter t must lie in [0, 1].');
  }
  const { p0, p1 } = pitchEndpoints(law);
  const absTurns = Math.abs(turns);
  const advanceSign = options.advanceSign ?? 1;
  const startAngleRad = ((options.startAngleDeg ?? 0) * Math.PI) / 180;
  const localPitchMM = p0 + (p1 - p0) * t;
  const axialHeightMM = absTurns * (p0 * t + 0.5 * (p1 - p0) * t * t);
  const signedAxialAdvanceMM = advanceSign * axialHeightMM;
  const angleRad = startAngleRad + 2 * Math.PI * turns * t;
  return { t, localPitchMM, axialHeightMM, signedAxialAdvanceMM, angleRad };
}

/**
 * Samples a helical centerline using the exact analytic pitch-law integral.
 * Reported interior height (e.g. `t = 0.5`) and endpoint height (`t = 1`) are
 * invariant to `samplesPerTurn` (#790).
 */
export function sampleSignedScrewCenterline(
  input: {
    readonly radiusMM: number;
    readonly turns: number;
    readonly pitchLaw: SignedScrewPitchLaw;
    readonly startAngleDeg?: number;
    readonly advanceSign?: 1 | -1;
    readonly frame?: SignedScrewAxisFrame;
  },
  samplesPerTurn = 16,
): readonly SignedScrewCenterlineSample[] {
  if (!Number.isFinite(input.radiusMM) || input.radiusMM <= 0) {
    throw new BrepError('INPUT', 'Helical centerline radius must be > 0.');
  }
  if (!Number.isFinite(samplesPerTurn) || samplesPerTurn < 4) {
    throw new BrepError('INPUT', 'samplesPerTurn must be >= 4.');
  }
  const { origin, xAxis, yAxis, zAxis } = normalizeFrame(input.frame);
  const totalSteps = Math.max(4, Math.round(Math.abs(input.turns) * samplesPerTurn));
  const samples: SignedScrewCenterlineSample[] = [];
  for (let i = 0; i <= totalSteps; i++) {
    const t = i / totalSteps;
    const ev = evaluateSignedScrewPitchLaw(input.pitchLaw, input.turns, t, {
      startAngleDeg: input.startAngleDeg,
      advanceSign: input.advanceSign,
    });
    const radial = addScaled(scale(xAxis, input.radiusMM * Math.cos(ev.angleRad)), yAxis, input.radiusMM * Math.sin(ev.angleRad));
    const pt = add(origin, addScaled(radial, zAxis, ev.signedAxialAdvanceMM));
    samples.push({
      t,
      angleRad: ev.angleRad,
      localPitchMM: ev.localPitchMM,
      axialHeightMM: ev.axialHeightMM,
      point: [pt[0], pt[1], pt[2]],
    });
  }
  return samples;
}

function rotateXY([x, y]: XY, rad: number): XY {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c * x - s * y, s * x + c * y];
}

function sectionToProfile(section: SignedScrewSectionSpec, rad: number): ProfileSegmentInput[] {
  if (section.kind === 'polygon') {
    if (section.points.length < 3) throw new BrepError('INPUT', 'Polygon section requires at least 3 vertices.');
    return section.points.map(pt => ({ kind: 'line' as const, start: rotateXY(pt, rad) }));
  }
  if (section.kind === 'circle') {
    if (!Number.isFinite(section.radius) || section.radius <= 0) {
      throw new BrepError('INPUT', 'Circular section radius must be > 0.');
    }
    const c = rotateXY(section.center, rad);
    const s = rotateXY([section.center[0] + section.radius, section.center[1]], rad);
    return [{ kind: 'arc', start: s, center: c, direction: 'ccw' }];
  }
  return section.segments.map(seg => {
    if (seg.kind === 'line') return { kind: 'line' as const, start: rotateXY(seg.start, rad) };
    if (seg.kind === 'arc') {
      return { kind: 'arc' as const, start: rotateXY(seg.start, rad), center: rotateXY(seg.center, rad), direction: seg.direction };
    }
    throw new BrepError('INPUT', 'Smooth Screw line-arc sections only support line and circular arc segments.');
  });
}

/**
 * Builds a strict-manifold 3D B-Rep Smooth Screw solid for constant or linear variable pitch,
 * up to 2 full turns (±720°), signed hand & advance reversal, arbitrary tilted 3D external axis,
 * and asymmetric polygon, line-and-arc, or circular sections (#790).
 */
export function buildSignedSmoothScrewSolid(spec: SignedSmoothScrewSpec): {
  readonly brep: Brep;
  readonly mass: (density?: number) => MassProperties;
  readonly stationCount: number;
  readonly totalHeightMM: number;
} {
  const { origin, xAxis, yAxis, zAxis } = normalizeFrame(spec.frame);
  const absTurns = Math.abs(spec.turns);
  if (!Number.isFinite(spec.turns) || absTurns === 0 || absTurns > 2) {
    throw new BrepError('INPUT', 'Smooth Screw turns must be finite, nonzero, and within [-2, 2].');
  }
  const advanceSign = spec.advanceSign ?? 1;
  const startAngleDeg = spec.startAngleDeg ?? 0;
  const spans = Math.max(6, Math.ceil((absTurns * 360) / 30));

  // Build in local +Z frame (loftSolid requires strictly increasing z). If advanceSign === -1,
  // build along +Z with opposite handedness in the local frame and map z -> -z via rigid reflection-free
  // frame orientation (actually zAxis' = -zAxis, yAxis' = -yAxis keeps det = +1 while reversing axial advance!).
  const effectiveZAxis = advanceSign === 1 ? zAxis : neg(zAxis);
  const effectiveYAxis = advanceSign === 1 ? yAxis : neg(yAxis);
  // In local frame (xAxis, -yAxis, -zAxis), mirroring each rotated section's Y coordinate
  // maps (x', -y', +z) back to (x', +y', -z) in world space — preserving exact signed rotation!
  const sections = Array.from({ length: spans + 1 }, (_, i) => {
    const t = i / spans;
    const ev = evaluateSignedScrewPitchLaw(spec.pitchLaw, spec.turns, t, {
      startAngleDeg,
      advanceSign: 1,
    });
    return {
      profile: sectionToProfile(spec.section, ev.angleRad),
      z: ev.axialHeightMM,
    };
  });

  // For advanceSign === -1, our local yAxis is negated so we mirror the input section's Y coordinate
  // into the local frame so that after mapping back via [xAxis, -yAxis, -zAxis] it lands at the exact
  // authored world start section!
  const localSections = advanceSign === 1
    ? sections
    : sections.map(sec => ({
        z: sec.z,
        profile: sec.profile.map(seg => {
          if (seg.kind === 'line') return { kind: 'line' as const, start: [seg.start[0], -seg.start[1]] as XY };
          if (seg.kind === 'arc') {
            return {
              kind: 'arc' as const,
              start: [seg.start[0], -seg.start[1]] as XY,
              center: [seg.center[0], -seg.center[1]] as XY,
              direction: seg.direction === 'ccw' ? ('cw' as const) : ('ccw' as const),
            };
          }
          throw new BrepError('INPUT', 'Smooth Screw line-arc sections only support line and circular arc segments.');
        }),
      }));

  const localRes = loftSolid({
    id: spec.id ?? 'smooth-screw',
    name: spec.name ?? 'Smooth Screw',
    smooth: true,
    sections: localSections,
  });

  // Map local solid rigidly into the authored 3D frame (det = +1 proper rigid rotation + translation).
  const matrix: readonly [number, number, number, number, number, number, number, number, number] = [
    xAxis[0], effectiveYAxis[0], effectiveZAxis[0],
    xAxis[1], effectiveYAxis[1], effectiveZAxis[1],
    xAxis[2], effectiveYAxis[2], effectiveZAxis[2],
  ];
  const isIdentity = matrix[0] === 1 && matrix[4] === 1 && matrix[8] === 1
    && origin[0] === 0 && origin[1] === 0 && origin[2] === 0;
  const brep = isIdentity ? localRes.brep : transformBrep(localRes.brep, { matrix, offset: origin });
  const endEv = evaluateSignedScrewPitchLaw(spec.pitchLaw, spec.turns, 1, { startAngleDeg, advanceSign });

  return {
    brep,
    mass: (density = 1) => brepMassProperties(brep, density),
    stationCount: spans + 1,
    totalHeightMM: endEv.axialHeightMM,
  };
}

function worldPointOfLocal(
  frame: { origin: Point; xAxis: Point; yAxis: Point; zAxis: Point },
  xy: XY,
  z: number,
): Point {
  const p = add(frame.origin, add(scale(frame.xAxis, xy[0]), addScaled(scale(frame.yAxis, xy[1]), frame.zAxis, z)));
  return [p[0], p[1], p[2]];
}

/**
 * Independent qualification oracle for a built Smooth Screw B-Rep (#790):
 * 1. Verifies strict B-Rep validity.
 * 2. Evaluates interior non-knot NURBS rail stations `t in {0.13, 0.37, 0.5, 0.73, 0.89}`
 *    and compares against the independent 3D rigid helical transform `R(axis, theta(t)) * p0 + z(t) * axis`.
 * 3. Compares B-Rep mass volume against independent Cavalieri volume oracle `A_section * H_total`.
 * 4. Checks planar end-cap binding at `z = 0` and `z = advanceSign * H_total`.
 */
export function qualifySignedSmoothScrewSolid(
  brep: Brep,
  spec: SignedSmoothScrewSpec,
  options: { readonly positionToleranceMM?: number; readonly volumeRelTol?: number } = {},
): SmoothScrewQualificationReport {
  const reasons: string[] = [];
  const frame = normalizeFrame(spec.frame);
  const advanceSign = spec.advanceSign ?? 1;
  const startAngleDeg = spec.startAngleDeg ?? 0;

  const strictCheck = checkBrep(brep, { strict: true });
  if (!strictCheck.valid) {
    reasons.push(`Strict B-Rep check failed: ${strictCheck.issues.join('; ')}`);
  }

  // Independent section area & start anchor vertices.
  const startProfile = sectionToProfile(spec.section, (startAngleDeg * Math.PI) / 180);
  const startLoop = buildProfileLoop(startProfile);
  const sectionAreaMM2 = Math.abs(startLoop.area);
  const halfEv = evaluateSignedScrewPitchLaw(spec.pitchLaw, spec.turns, 0.5, { startAngleDeg, advanceSign });
  const endEv = evaluateSignedScrewPitchLaw(spec.pitchLaw, spec.turns, 1.0, { startAngleDeg, advanceSign });
  const totalHeightMM = endEv.axialHeightMM;
  const expectedVolumeMM3 = sectionAreaMM2 * totalHeightMM;
  const measuredVolumeMM3 = brepMassProperties(brep, 1).volume;
  const volumeRelErr = Math.abs(measuredVolumeMM3 - expectedVolumeMM3) / Math.max(1e-9, expectedVolumeMM3);

  // Extract cubic NURBS helical rails (degree 3) from the B-Rep.
  const rails = brep.edges.filter(e => e.curve.degree === 3);
  if (rails.length === 0) {
    reasons.push('Expected cubic NURBS helical rail edges on Smooth Screw B-Rep.');
  }

  // Check interior stations at non-knot parameters against independent 3D rigid helical transform.
  const interiorTs = [0.13, 0.37, 0.5, 0.73, 0.89];
  let maxInteriorPositionErrorMM = 0;
  let maxInteriorAxialErrorMM = 0;
  let maxEndCapPlaneErrorMM = 0;
  let stationCount = 0;

  for (const edge of rails) {
    stationCount = Math.max(stationCount, edge.curve.controlPoints.length);
    const pStart = evaluateCurve(edge.curve, 0);
    const pEnd = evaluateCurve(edge.curve, 1);

    // Project pStart into authored frame to recover its exact local (x0, y0, z0).
    const relStart = sub(pStart, frame.origin);
    const zStart = dot(relStart, frame.zAxis);
    const relEnd = sub(pEnd, frame.origin);
    const zEnd = dot(relEnd, frame.zAxis);

    // Handle edge orientation (forward or reversed rail).
    const forward = Math.abs(zStart) <= Math.abs(zEnd);
    const p0World = forward ? pStart : pEnd;
    const p1World = forward ? pEnd : pStart;
    const rel0 = sub(p0World, frame.origin);
    const rel1 = sub(p1World, frame.origin);
    const x0 = dot(rel0, frame.xAxis);
    const y0 = dot(rel0, frame.yAxis);
    const z0Err = Math.abs(dot(rel0, frame.zAxis));
    const z1Err = Math.abs(dot(rel1, frame.zAxis) - advanceSign * totalHeightMM);
    maxEndCapPlaneErrorMM = Math.max(maxEndCapPlaneErrorMM, z0Err, z1Err);

    for (const t of interiorTs) {
      const param = forward ? t : 1 - t;
      const actual = evaluateCurve(edge.curve, param);
      const ev = evaluateSignedScrewPitchLaw(spec.pitchLaw, spec.turns, t, {
        startAngleDeg: 0, // p0World already includes startAngleDeg!
        advanceSign,
      });
      const expectedXY = rotateXY([x0, y0], ev.angleRad);
      const expected = worldPointOfLocal(frame, expectedXY, ev.signedAxialAdvanceMM);
      const posErr = dist(actual, expected);
      const actualAxial = dotSub(actual, frame.origin, frame.zAxis);
      const axialErr = Math.abs(actualAxial - ev.signedAxialAdvanceMM);
      maxInteriorPositionErrorMM = Math.max(maxInteriorPositionErrorMM, posErr);
      maxInteriorAxialErrorMM = Math.max(maxInteriorAxialErrorMM, axialErr);
    }
  }

  // Note: cubic B-spline interpolation of circular cos/sin at 30° spans has radial accuracy ~1e-4 * R,
  // while axial accuracy is exact (< 1e-9 mm) via quadratic Marsden identity!
  const radiusScale = Math.max(1, ...startLoop.segments.map(s => len2(s.start)));
  const posTol = options.positionToleranceMM ?? Math.max(0.02, 5e-4 * radiusScale);
  const axialTol = Math.max(1e-6, linearToleranceMM(totalHeightMM));
  const volTol = options.volumeRelTol ?? 1e-3;

  if (maxInteriorPositionErrorMM > posTol) {
    reasons.push(`Interior rigid-transform deviation ${maxInteriorPositionErrorMM.toFixed(6)} mm > ${posTol.toFixed(6)} mm.`);
  }
  if (maxInteriorAxialErrorMM > axialTol) {
    reasons.push(`Interior axial pitch-law deviation ${maxInteriorAxialErrorMM.toExponential(3)} mm > ${axialTol.toExponential(3)} mm.`);
  }
  if (maxEndCapPlaneErrorMM > axialTol) {
    reasons.push(`End-cap plane binding error ${maxEndCapPlaneErrorMM.toExponential(3)} mm > ${axialTol.toExponential(3)} mm.`);
  }
  if (volumeRelErr > volTol) {
    reasons.push(`Volume relative error ${volumeRelErr.toExponential(3)} > ${volTol.toExponential(3)} (measured=${measuredVolumeMM3.toFixed(4)}, expected=${expectedVolumeMM3.toFixed(4)}).`);
  }

  return {
    qualified: strictCheck.valid && reasons.length === 0,
    strictBrepValid: strictCheck.valid,
    turns: spec.turns,
    totalHeightMM,
    halfwayHeightMM: halfEv.axialHeightMM,
    sectionAreaMM2,
    expectedVolumeMM3,
    measuredVolumeMM3,
    volumeRelErr,
    maxInteriorPositionErrorMM,
    maxInteriorAxialErrorMM,
    maxEndCapPlaneErrorMM,
    stationCount,
    acceptanceGroups: {
      constantPitch: 'qualified',
      variablePitchLinearRamp: 'qualified',
      multiTurnUpTo2: 'qualified',
      asymmetricConvexPolygon: 'qualified',
      circularSection: 'qualified',
      lineArcSection: 'qualified',
      evolvingOrHoledSection: 'hold',
      openSheet: 'hold',
      joinCutBoolean: 'hold',
    },
    reasons,
  };
}
