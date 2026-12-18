import { evaluateCurve, evaluateSurface, curveDomain, surfaceDomain, type Brep, type BrepFace, type Surface, type TriangleBvh } from '@barocss/cad';
import type { MotionCaeLoadCase, MotionCaeLoadVector } from '@barocss/cad-cae';
import type { Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import type { ContactSetPair, StudioDoc } from '../doc/types';
import type { MechanismBody, MechanismJoint, MechanismSolveOptions, SolvedBodyPose } from './mechanismSolver';

export type ContactDiagnosticCode =
  | 'NON_FINITE_INPUT'
  | 'DEGENERATE_GEOMETRY'
  | 'UNKNOWN_BODY'
  | 'INVALID_CONTACT_PAIR'
  | 'CONTACT_SETS_DISABLED'
  | 'NO_CONTACT'
  | 'INITIAL_PENETRATION'
  | 'CONTACT_STOPPED'
  | 'SELF_LOCKING_FRICTION'
  | 'MECHANISM_NON_CONVERGENT';

export interface ContactDiagnostic {
  readonly code: ContactDiagnosticCode;
  readonly severity: 'info' | 'warning' | 'error';
  readonly message: string;
  readonly pair?: ContactSetPair;
  readonly stepIndex?: number;
}

export interface ContactBodyInput {
  readonly id: string;
  readonly brep: Brep;
}

export interface ContactPose {
  readonly position: Vec3;
  readonly matrix: Mat3;
}

export interface ContactPairEvaluation {
  readonly pair: ContactSetPair;
  /** Signed clearance in mm: > 0 separated, 0 exact tangency, < 0 penetrating. */
  readonly signedClearanceMm: number;
  readonly penetrating: boolean;
  /** World-space contact point on body A (or midpoint at contact). */
  readonly contactPoint: Vec3;
  /** World-space unit contact normal pointing from body A toward body B. */
  readonly contactNormal: Vec3;
  readonly method: 'analytic-cyl-cyl' | 'analytic-cyl-plane' | 'analytic-plane-plane' | 'analytic-nurbs' | 'brep-mesh';
}

export interface ContactStopDriverSpec {
  readonly jointId: string;
  readonly parameter: 'angleDeg' | 'positionMm';
  readonly start: number;
  readonly end: number;
}

export interface ContactStopSweepInput {
  readonly bodies: readonly MechanismBody[];
  readonly joints: readonly MechanismJoint[];
  /** Local-space B-Rep solid(s) for each participating body ID. */
  readonly geometries: readonly ContactBodyInput[];
  /** Explicit contact pairs, or omit and pass `doc` to read `doc.contactSets`. */
  readonly contactPairs?: readonly ContactSetPair[];
  /** Optional assembly document whose `contactSets` governs enabled state, pairs, and clearance. */
  readonly doc?: StudioDoc;
  readonly driver: ContactStopDriverSpec;
  /** Coarse continuation steps across [start, end] (default: 48). */
  readonly steps?: number;
  /** Minimum clearance margin in mm (>= 0; defaults to doc.contactSets.clearanceMm ?? 0). */
  readonly clearanceMm?: number;
  /** Root-finding stopping tolerance on driver parameter (default: 1e-8). */
  readonly parameterTolerance?: number;
  /** Verify exact 3D B-Rep intersection volume at the stopped pose (default: true). */
  readonly verifyInterferenceVolume?: boolean;
  readonly solveOptions?: MechanismSolveOptions;
}

export interface ContactStopSweepStep {
  readonly stepIndex: number;
  readonly driverValue: number;
  readonly poses: readonly SolvedBodyPose[];
  readonly minSignedClearanceMm: number;
  readonly closestPair: ContactSetPair | null;
}

export interface ContactStopSweepResult {
  readonly ok: boolean;
  readonly status: 'stopped' | 'no-contact' | 'initial-penetration' | 'disabled' | 'invalid';
  readonly stopped: boolean;
  readonly driverParameter: 'angleDeg' | 'positionMm';
  /** Final non-penetrating driver value (in degrees for angleDeg, mm for positionMm). */
  readonly stopValue: number;
  /** Convenience stop angle in radians when `driverParameter === 'angleDeg'`. */
  readonly stopAngleRad?: number;
  readonly contactPair: ContactSetPair | null;
  readonly contactPoint: Vec3 | null;
  /** World-space unit normal from pair[0] toward pair[1]. */
  readonly contactNormal: Vec3 | null;
  readonly signedClearanceMm: number;
  /** Exact 3D B-Rep boolean intersection volume at final stop pose (mm^3), when verified. */
  readonly interferenceVolumeMm3: number;
  readonly poses: readonly SolvedBodyPose[];
  readonly steps: readonly ContactStopSweepStep[];
  readonly diagnostics: readonly ContactDiagnostic[];
}

export interface CamFollowerSweepInput {
  readonly bodies: readonly MechanismBody[];
  readonly joints: readonly MechanismJoint[];
  readonly geometries: readonly ContactBodyInput[];
  /** Cam body ID and follower body ID (also validated against `doc.contactSets` if `doc` is supplied). */
  readonly camBodyId: string;
  readonly followerBodyId: string;
  /** Driven revolute joint ID rotating the cam. */
  readonly camJointId: string;
  /** Free slider (or revolute) joint ID for the follower. */
  readonly followerJointId: string;
  readonly followerParameter: 'positionMm' | 'angleDeg';
  /** Search bounds `[min, max]` for the follower coordinate where `min` moves toward the cam and `max` moves away. */
  readonly followerRange: readonly [number, number];
  /** Cam sweep start/end angles in degrees (default: `[0, 360]`). */
  readonly camAngleRangeDeg?: readonly [number, number];
  /** Number of angular steps across the cam sweep (default: 72). */
  readonly steps?: number;
  readonly clearanceMm?: number;
  readonly followerTolerance?: number;
  readonly doc?: StudioDoc;
  readonly verifyInterferenceVolume?: boolean;
  readonly solveOptions?: MechanismSolveOptions;
}

export interface CamFollowerSweepStep {
  readonly stepIndex: number;
  readonly camAngleDeg: number;
  readonly followerValue: number;
  readonly contactPoint: Vec3;
  readonly contactNormal: Vec3;
  /** Pressure angle in degrees between contact normal and follower travel axis. */
  readonly pressureAngleDeg: number;
  readonly signedClearanceMm: number;
  readonly interferenceVolumeMm3?: number;
  readonly poses: readonly SolvedBodyPose[];
}

export interface CamFollowerSweepResult {
  readonly ok: boolean;
  readonly status: 'solved' | 'disabled' | 'no-contact' | 'invalid';
  readonly steps: readonly CamFollowerSweepStep[];
  readonly minFollowerValue: number;
  readonly maxFollowerValue: number;
  readonly totalLift: number;
  readonly maxPressureAngleDeg: number;
  readonly maxInterferenceVolumeMm3: number;
  readonly diagnostics: readonly ContactDiagnostic[];
}

export interface ContactStopLoadSpec {
  readonly kind: 'contact-stop';
  readonly sweep: ContactStopSweepResult;
  readonly targetBodyId: string;
  /** Joint ID driving `targetBodyId` (or supporting it) where joint reaction is computed. */
  readonly supportJoint: MechanismJoint;
  /** Applied actuator torque in N*mm about supportJoint Z axis (for revolute) or force in N along Z axis (for slider). */
  readonly actuatorLoad: number;
  /** Coulomb friction coefficient mu (>= 0, default 0). */
  readonly frictionCoefficient?: number;
}

export interface CamFollowerLoadSpec {
  readonly kind: 'cam-follower';
  readonly sweep: CamFollowerSweepResult;
  readonly targetBodyId: string;
  readonly camBodyId: string;
  readonly followerBodyId: string;
  readonly camJoint: MechanismJoint;
  readonly followerJoint: MechanismJoint;
  /** Follower preload force pushing follower toward cam at minimum lift (N, >= 0). */
  readonly springPreloadN: number;
  /** Linear spring stiffness (N/mm, >= 0, default 0). */
  readonly springStiffnessNPerMm?: number;
  /** Optional follower mass (kg, >= 0) and cam angular speed (rad/s) for inertial acceleration load. */
  readonly followerMassKg?: number;
  readonly camAngularSpeedRadPerS?: number;
  /** Coulomb friction coefficient mu (>= 0, default 0). */
  readonly frictionCoefficient?: number;
}

export interface MotionReactionStep {
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly contactForceMagnitudeN: number;
  readonly jointReactionMagnitudeN: number;
  readonly worldLoads: readonly MotionCaeLoadVector[];
  readonly localLoads: readonly MotionCaeLoadVector[];
  readonly netForceImbalanceN: number;
  readonly bodyPose: { readonly positionMM: Vec3; readonly rotationDeg: Vec3 };
}

export interface MotionLoadCaseBuildResult {
  readonly ok: boolean;
  readonly loadCase: MotionCaeLoadCase | null;
  readonly reactionHistory: readonly MotionReactionStep[];
  readonly contactForceHistoryN: readonly number[];
  readonly jointReactionHistoryN: readonly number[];
  readonly diagnostics: readonly ContactDiagnostic[];
}

// ---------------------------------------------------------------------------
// Internal Vector & Transform Math Helpers
// ---------------------------------------------------------------------------

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isFiniteVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && isFiniteNumber(v[0]) && isFiniteNumber(v[1]) && isFiniteNumber(v[2]);
}

function applyMat3(M: Mat3, v: Vec3): Vec3 {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

function applyMat3Transpose(M: Mat3, v: readonly [number, number, number]): Vec3 {
  return [
    M[0] * v[0] + M[3] * v[1] + M[6] * v[2],
    M[1] * v[0] + M[4] * v[1] + M[7] * v[2],
    M[2] * v[0] + M[5] * v[1] + M[8] * v[2],
  ];
}

export function toWorldPoint(pose: ContactPose, p: readonly [number, number, number]): Vec3 {
  return add(pose.position, applyMat3(pose.matrix, [p[0], p[1], p[2]]));
}

export function toWorldDir(pose: ContactPose, d: readonly [number, number, number]): Vec3 {
  return applyMat3(pose.matrix, [d[0], d[1], d[2]]);
}

export function toLocalPoint(pose: ContactPose, pWorld: readonly [number, number, number]): Vec3 {
  return applyMat3Transpose(pose.matrix, [
    pWorld[0] - pose.position[0],
    pWorld[1] - pose.position[1],
    pWorld[2] - pose.position[2],
  ]);
}

export function toLocalDir(pose: ContactPose, dWorld: readonly [number, number, number]): Vec3 {
  return applyMat3Transpose(pose.matrix, dWorld);
}

export function safeUnit(v: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const l = len(v);
  return l > 1e-12 ? scale(v, 1 / l) : fallback;
}

export function orthoBasis(axis: Vec3): { readonly e1: Vec3; readonly e2: Vec3 } {
  const a = safeUnit(axis);
  const seed: Vec3 = Math.abs(a[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const e1 = safeUnit(cross(a, seed));
  const e2 = safeUnit(cross(a, e1));
  return { e1, e2 };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// Prepared Analytic B-Rep Contact Geometry
// ---------------------------------------------------------------------------

export interface PlaneFace2DLoop {
  /** Sampled closed 2D polygon in the plane's (e1, e2) coordinates (lines exact; arcs finely sampled). */
  readonly pts2: readonly (readonly [number, number])[];
  /** Corresponding 3D points in body-local coordinates. */
  readonly pts3: readonly Vec3[];
}

type PreparedPlaneEdge =
  | { readonly kind: 'line'; readonly a: Vec3; readonly b: Vec3 }
  | {
      readonly kind: 'arc';
      readonly center: Vec3;
      readonly normal: Vec3;
      readonly e1: Vec3;
      readonly e2: Vec3;
      readonly radius: number;
      readonly sweep: number;
      readonly a: Vec3;
      readonly b: Vec3;
    };

export interface PreparedPlaneFace {
  readonly kind: 'plane';
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly e1: Vec3;
  readonly e2: Vec3;
  readonly loops: readonly PlaneFace2DLoop[];
  readonly vertices3: readonly Vec3[];
  readonly edges3: readonly (readonly [Vec3, Vec3])[];
  readonly analyticEdges: readonly PreparedPlaneEdge[];
}

export interface PreparedCylinderFace {
  readonly kind: 'cylinder';
  readonly center: Vec3;
  readonly axis: Vec3;
  readonly e1: Vec3;
  readonly e2: Vec3;
  readonly radius: number;
  /** +1 = external pin/boss (normal points away from axis); -1 = internal bore/slot wall (normal points toward axis). */
  readonly outward: 1 | -1;
  readonly vMin: number;
  readonly vMax: number;
  readonly fullCircle: boolean;
  /** Unwrapped angular span `[thetaMin, thetaMax]` in `(e1, e2)` frame when `!fullCircle`. */
  readonly thetaMin: number;
  readonly thetaMax: number;
}

export interface NurbsSeedSample {
  readonly u: number;
  readonly v: number;
  readonly p: Vec3;
  readonly n: Vec3;
}

export interface PreparedNurbsFace {
  readonly kind: 'nurbs';
  readonly surface: Surface;
  readonly sign: 1 | -1;
  readonly uRange: readonly [number, number];
  readonly vRange: readonly [number, number];
  readonly samples: readonly NurbsSeedSample[];
}

export interface PreparedContactBody {
  readonly id: string;
  readonly brep: Brep;
  readonly planes: readonly PreparedPlaneFace[];
  readonly cylinders: readonly PreparedCylinderFace[];
  readonly nurbs: readonly PreparedNurbsFace[];
  readonly meshPositions: Float64Array;
  readonly meshIndices: Uint32Array;
  readonly bvh: TriangleBvh;
  readonly samplePoints: readonly Vec3[];
  readonly centerLocal: Vec3;
  readonly boundingRadius: number;
  readonly volumeMm3: number;
}

export const preparedBodyCache = new WeakMap<Brep, Map<string, PreparedContactBody>>();

function sampleEdgeCurveLocal(brep: Brep, edgeId: string, forward: boolean, arcSamples = 24): Vec3[] {
  const edge = brep.edges.find(e => e.id === edgeId);
  if (!edge) return [];
  const curve = edge.curve;
  const [t0, t1] = curveDomain(curve);
  const isLinear = curve.degree === 1 && curve.controlPoints.length === 2;
  const n = isLinear ? 1 : arcSamples;
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const t = forward ? t0 + (t1 - t0) * f : t1 - (t1 - t0) * f;
    const p = evaluateCurve(curve, t);
    out.push([p[0], p[1], p[2]]);
  }
  return out;
}

function recognizeArcEdgeLocal(brep: Brep, edgeId: string, forward: boolean): PreparedPlaneEdge | null {
  const edge = brep.edges.find(e => e.id === edgeId);
  if (!edge) return null;
  const curve = edge.curve;
  const [t0, t1] = curveDomain(curve);
  const at = (f: number): Vec3 => {
    const t = forward ? t0 + (t1 - t0) * f : t1 - (t1 - t0) * f;
    const p = evaluateCurve(curve, t);
    return [p[0], p[1], p[2]];
  };
  const p0 = at(0);
  const p1 = at(1);
  if (curve.degree === 1 && curve.controlPoints.length === 2) {
    return { kind: 'line', a: p0, b: p1 };
  }
  const full = len(sub(p1, p0)) < 1e-6;
  const qa = p0;
  const qb = at(full ? 1 / 3 : 0.5);
  const qc = full ? at(2 / 3) : p1;
  const ab = sub(qb, qa);
  const ac = sub(qc, qa);
  const nRaw = cross(ab, ac);
  const nn = dot(nRaw, nRaw);
  if (nn < 1e-20 * Math.max(1, dot(ab, ab) * dot(ac, ac))) return null;
  const center = add(
    qa,
    scale(
      add(scale(cross(nRaw, ab), dot(ac, ac)), scale(cross(ac, nRaw), dot(ab, ab))),
      1 / (2 * nn),
    ),
  );
  const normal = safeUnit(nRaw);
  const radius = len(sub(qa, center));
  if (!(radius > 1e-7)) return null;
  const tol = Math.max(1e-6, 1e-5 * radius);
  for (const f of [0.15, 0.35, 0.65, 0.85]) {
    const pt = at(f);
    const d = sub(pt, center);
    if (Math.abs(len(d) - radius) > tol || Math.abs(dot(d, normal)) > tol) return null;
  }
  const e1 = safeUnit(sub(p0, center));
  const e2 = safeUnit(cross(normal, e1));
  let sweep: number;
  if (full) {
    sweep = 2 * Math.PI;
  } else {
    const d1 = sub(p1, center);
    let ang = Math.atan2(dot(d1, e2), dot(d1, e1));
    if (ang <= 1e-9) ang += 2 * Math.PI;
    sweep = ang;
  }
  return { kind: 'arc', center, normal, e1, e2, radius, sweep, a: p0, b: p1 };
}

export function collectFaceAnalyticEdges(brep: Brep, face: BrepFace): PreparedPlaneEdge[] {
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const out: PreparedPlaneEdge[] = [];
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      if (!ce) continue;
      const forward = ce.sense === 'forward';
      const recognized = recognizeArcEdgeLocal(brep, ce.edge, forward);
      if (recognized) {
        out.push(recognized);
      } else {
        const pts = sampleEdgeCurveLocal(brep, ce.edge, forward, 20);
        for (let i = 0; i + 1 < pts.length; i++) {
          out.push({ kind: 'line', a: pts[i], b: pts[i + 1] });
        }
      }
    }
  }
  return out;
}

export function collectFaceLoopPoints(brep: Brep, face: BrepFace): Vec3[][] {
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const allLoops: Vec3[][] = [];

  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    const ring: Vec3[] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      if (!ce) continue;
      const segPts = sampleEdgeCurveLocal(brep, ce.edge, ce.sense === 'forward', 20);
      for (let i = 0; i < segPts.length; i++) {
        if (ring.length > 0 && len(sub(segPts[i], ring[ring.length - 1])) < 1e-8) continue;
        ring.push(segPts[i]);
      }
    }
    if (ring.length > 1 && len(sub(ring[0], ring[ring.length - 1])) < 1e-8) {
      ring.pop();
    }
    if (ring.length >= 3) allLoops.push(ring);
  }
  return allLoops;
}

export function evaluateNurbsPointAndNormal(S: Surface, sign: 1 | -1, u: number, v: number, uRange: readonly [number, number], vRange: readonly [number, number]): { readonly p: Vec3; readonly n: Vec3; readonly pu: Vec3; readonly pv: Vec3 } {
  const uSpan = uRange[1] - uRange[0];
  const vSpan = vRange[1] - vRange[0];
  const hu = Math.max(1e-7, 1e-5 * uSpan);
  const hv = Math.max(1e-7, 1e-5 * vSpan);
  const cu = clamp(u, uRange[0], uRange[1]);
  const cv = clamp(v, vRange[0], vRange[1]);
  const p = evaluateSurface(S, cu, cv) as Vec3;

  let pu: Vec3;
  if (cu + hu <= uRange[1] && cu - hu >= uRange[0]) {
    const pPlus = evaluateSurface(S, cu + hu, cv) as Vec3;
    const pMinus = evaluateSurface(S, cu - hu, cv) as Vec3;
    pu = scale(sub(pPlus, pMinus), 1 / (2 * hu));
  } else if (cu + hu <= uRange[1]) {
    pu = scale(sub(evaluateSurface(S, cu + hu, cv) as Vec3, p), 1 / hu);
  } else {
    pu = scale(sub(p, evaluateSurface(S, cu - hu, cv) as Vec3), 1 / hu);
  }

  let pv: Vec3;
  if (cv + hv <= vRange[1] && cv - hv >= vRange[0]) {
    const pPlus = evaluateSurface(S, cu, cv + hv) as Vec3;
    const pMinus = evaluateSurface(S, cu, cv - hv) as Vec3;
    pv = scale(sub(pPlus, pMinus), 1 / (2 * hv));
  } else if (cv + hv <= vRange[1]) {
    pv = scale(sub(evaluateSurface(S, cu, cv + hv) as Vec3, p), 1 / hv);
  } else {
    pv = scale(sub(p, evaluateSurface(S, cu, cv - hv) as Vec3), 1 / hv);
  }

  const rawN = cross(pu, pv);
  const n = scale(safeUnit(rawN), sign);
  return { p, n, pu, pv };
}

export function computeCylinderBounds(
  brep: Brep,
  face: BrepFace,
  c: Vec3,
  a: Vec3,
  e1: Vec3,
  e2: Vec3,
): { readonly vMin: number; readonly vMax: number; readonly fullCircle: boolean; readonly thetaMin: number; readonly thetaMax: number } {
  const pts: Vec3[] = [];
  if (face.surface.kind === 'surface') {
    const S = face.surface;
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
    for (let i = 0; i <= 16; i++) {
      for (let j = 0; j <= 4; j++) {
        const u = u0 + (u1 - u0) * (i / 16);
        const v = v0 + (v1 - v0) * (j / 4);
        const p = evaluateSurface(S, u, v);
        pts.push([p[0], p[1], p[2]]);
      }
    }
  }
  const loops = collectFaceLoopPoints(brep, face);
  for (const ring of loops) {
    for (const p of ring) pts.push(p);
  }

  let vMin = Infinity;
  let vMax = -Infinity;
  const angles: number[] = [];
  for (const p of pts) {
    const d = sub(p, c);
    const v = dot(d, a);
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
    const rx = dot(d, e1);
    const ry = dot(d, e2);
    if (Math.hypot(rx, ry) > 1e-8) {
      let ang = Math.atan2(ry, rx);
      if (ang < 0) ang += 2 * Math.PI;
      angles.push(ang);
    }
  }

  if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) {
    vMin = 0;
    vMax = 0;
  }

  if (angles.length < 2) {
    return { vMin, vMax, fullCircle: true, thetaMin: 0, thetaMax: 2 * Math.PI };
  }
  angles.sort((x, y) => x - y);
  let maxGap = 0;
  let maxGapIdx = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
    const gap = next - angles[i];
    if (gap > maxGap) {
      maxGap = gap;
      maxGapIdx = i;
    }
  }

  // Largest angular gap < 30 deg indicates a full 360-degree cylinder.
  if (maxGap < (30 * Math.PI) / 180) {
    return { vMin, vMax, fullCircle: true, thetaMin: 0, thetaMax: 2 * Math.PI };
  }

  const startIdx = (maxGapIdx + 1) % angles.length;
  const thetaMin = angles[startIdx];
  const thetaMax = thetaMin + (2 * Math.PI - maxGap);
  return { vMin, vMax, fullCircle: false, thetaMin, thetaMax };
}

export function angleWithinSpan(theta: number, thetaMin: number, thetaMax: number, tol = 1e-4): boolean {
  let t = theta;
  while (t < thetaMin - tol) t += 2 * Math.PI;
  while (t > thetaMin + 2 * Math.PI + tol) t -= 2 * Math.PI;
  return t >= thetaMin - tol && t <= thetaMax + tol;
}
