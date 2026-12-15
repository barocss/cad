// Geometry-Based Physical Contact-Stop Solver, Cam-Follower Contact Sweep,
// and CAE Motion Load Case Reaction Bridge (#3862).
// Uses exact B-Rep analytic surface geometry (planes, cylinders, NURBS surfaces) and
// B-Rep boolean intersection volume verification — zero simple AABB approximations.
import {
  evaluateCurve,
  evaluateSurface,
  curveDomain,
  surfaceDomain,
  rayHit,
  triangleBvh,
  type Brep,
  type BrepFace,
  type Surface,
  type TriangleBvh,
} from '@barocss/cad';
import {
  booleanAnalytic,
  brepEnclosingBounds,
  brepMassProperties,
  faceGeometry,
  tessellateBrep,
  transformBrep,
} from '@barocss/cad/brep';
import type {
  MotionCaeLoadCase,
  MotionCaeLoadVector,
  MotionLoadSelectionMode,
} from '@barocss/cad-cae';
import { partBreps } from '../engine/evaluate';
import { eulerOf, type Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { canonicalContactPairKey } from '../doc/contactSets';
import type { ContactSetPair, StudioDoc } from '../doc/types';
import { resolveActiveContactPairs } from './contactSets';
import {
  solveClosedLoopMechanism,
  type MechanismBody,
  type MechanismJoint,
  type MechanismSolveOptions,
  type SolvedBodyPose,
} from './mechanismSolver';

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

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v: unknown): v is Vec3 {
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

function toWorldPoint(pose: ContactPose, p: readonly [number, number, number]): Vec3 {
  return add(pose.position, applyMat3(pose.matrix, [p[0], p[1], p[2]]));
}

function toWorldDir(pose: ContactPose, d: readonly [number, number, number]): Vec3 {
  return applyMat3(pose.matrix, [d[0], d[1], d[2]]);
}

function toLocalPoint(pose: ContactPose, pWorld: readonly [number, number, number]): Vec3 {
  return applyMat3Transpose(pose.matrix, [
    pWorld[0] - pose.position[0],
    pWorld[1] - pose.position[1],
    pWorld[2] - pose.position[2],
  ]);
}

function toLocalDir(pose: ContactPose, dWorld: readonly [number, number, number]): Vec3 {
  return applyMat3Transpose(pose.matrix, dWorld);
}

function safeUnit(v: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const l = len(v);
  return l > 1e-12 ? scale(v, 1 / l) : fallback;
}

function orthoBasis(axis: Vec3): { readonly e1: Vec3; readonly e2: Vec3 } {
  const a = safeUnit(axis);
  const seed: Vec3 = Math.abs(a[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const e1 = safeUnit(cross(a, seed));
  const e2 = safeUnit(cross(a, e1));
  return { e1, e2 };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// Prepared Analytic B-Rep Contact Geometry
// ---------------------------------------------------------------------------

interface PlaneFace2DLoop {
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

interface PreparedPlaneFace {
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

interface PreparedCylinderFace {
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

interface NurbsSeedSample {
  readonly u: number;
  readonly v: number;
  readonly p: Vec3;
  readonly n: Vec3;
}

interface PreparedNurbsFace {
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

const preparedBodyCache = new WeakMap<Brep, Map<string, PreparedContactBody>>();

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

function collectFaceAnalyticEdges(brep: Brep, face: BrepFace): PreparedPlaneEdge[] {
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

function collectFaceLoopPoints(brep: Brep, face: BrepFace): Vec3[][] {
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

function evaluateNurbsPointAndNormal(S: Surface, sign: 1 | -1, u: number, v: number, uRange: readonly [number, number], vRange: readonly [number, number]): { readonly p: Vec3; readonly n: Vec3; readonly pu: Vec3; readonly pv: Vec3 } {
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

function computeCylinderBounds(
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

function angleWithinSpan(theta: number, thetaMin: number, thetaMax: number, tol = 1e-4): boolean {
  let t = theta;
  while (t < thetaMin - tol) t += 2 * Math.PI;
  while (t > thetaMin + 2 * Math.PI + tol) t -= 2 * Math.PI;
  return t >= thetaMin - tol && t <= thetaMax + tol;
}

/**
 * Prepare a local-space B-Rep solid for high-precision analytic surface contact evaluation.
 * Returns `null` if the B-Rep is degenerate or cannot be tessellated.
 */
export function prepareContactBody(id: string, brep: Brep): PreparedContactBody | null {
  if (!brep || !Array.isArray(brep.faces) || brep.faces.length === 0) return null;
  const byId = preparedBodyCache.get(brep);
  const cached = byId?.get(id);
  if (cached) return cached;

  let bounds: { readonly min: Vec3; readonly max: Vec3 };
  try {
    const b = brepEnclosingBounds(brep);
    bounds = { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
  } catch {
    return null;
  }
  const span = sub(bounds.max, bounds.min);
  const scaleMM = Math.max(len(span), 1);
  if (!Number.isFinite(scaleMM) || scaleMM <= 1e-9) return null;

  let mesh;
  try {
    mesh = tessellateBrep(brep, { segmentsPerQuarter: 12 });
  } catch {
    return null;
  }
  if (!mesh || mesh.positions.length < 9 || mesh.indices.length < 3) return null;

  let volumeMm3 = 0;
  try {
    const mp = brepMassProperties(brep, 2.7);
    volumeMm3 = Number.isFinite(mp.volume) ? Math.abs(mp.volume) : 0;
  } catch {
    volumeMm3 = 0;
  }

  const planes: PreparedPlaneFace[] = [];
  const cylinders: PreparedCylinderFace[] = [];
  const nurbs: PreparedNurbsFace[] = [];
  const samplePoints: Vec3[] = [];

  for (const face of brep.faces) {
    let fg: ReturnType<typeof faceGeometry>;
    try {
      fg = faceGeometry(face, scaleMM);
    } catch {
      fg = { kind: 'other' };
    }

    if (fg.kind === 'plane') {
      const origin: Vec3 = [fg.o[0], fg.o[1], fg.o[2]];
      const normal = safeUnit([fg.n[0], fg.n[1], fg.n[2]]);
      const { e1, e2 } = orthoBasis(normal);
      const rawLoops = collectFaceLoopPoints(brep, face);
      const loops: PlaneFace2DLoop[] = [];
      const vertices3: Vec3[] = [];
      const edges3: [Vec3, Vec3][] = [];

      for (const ring of rawLoops) {
        const pts2: [number, number][] = [];
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i];
          const d = sub(p, origin);
          pts2.push([dot(d, e1), dot(d, e2)]);
          vertices3.push(p);
          const q = ring[(i + 1) % ring.length];
          edges3.push([p, q]);
        }
        loops.push({ pts2, pts3: ring });
      }
      if (loops.length > 0) {
        const analyticEdges = collectFaceAnalyticEdges(brep, face);
        planes.push({ kind: 'plane', origin, normal, e1, e2, loops, vertices3, edges3, analyticEdges });
        for (const edge of analyticEdges) {
          if (edge.kind === 'line') {
            if (samplePoints.length < 512) samplePoints.push(edge.a);
            if (samplePoints.length < 768) {
              samplePoints.push([
                0.5 * (edge.a[0] + edge.b[0]),
                0.5 * (edge.a[1] + edge.b[1]),
                0.5 * (edge.a[2] + edge.b[2]),
              ]);
            }
          }
        }
      }
      continue;
    }

    if (fg.kind === 'cylinder') {
      const center: Vec3 = [fg.c[0], fg.c[1], fg.c[2]];
      const axis = safeUnit([fg.a[0], fg.a[1], fg.a[2]]);
      const { e1, e2 } = orthoBasis(axis);
      const { vMin, vMax, fullCircle, thetaMin, thetaMax } = computeCylinderBounds(brep, face, center, axis, e1, e2);
      cylinders.push({
        kind: 'cylinder',
        center,
        axis,
        e1,
        e2,
        radius: fg.r,
        outward: fg.out,
        vMin,
        vMax,
        fullCircle,
        thetaMin,
        thetaMax,
      });
      // Seed surface points for point-in-solid checks
      const vMid = 0.5 * (vMin + vMax);
      const tCount = fullCircle ? 12 : 7;
      for (let i = 0; i < tCount; i++) {
        const th = fullCircle
          ? (2 * Math.PI * i) / tCount
          : thetaMin + ((thetaMax - thetaMin) * i) / Math.max(1, tCount - 1);
        const radDir = add(scale(e1, Math.cos(th)), scale(e2, Math.sin(th)));
        const pt = add(add(center, scale(axis, vMid)), scale(radDir, fg.r));
        if (samplePoints.length < 512) samplePoints.push(pt);
      }
      continue;
    }

    if (face.surface.kind === 'surface') {
      const S = face.surface;
      const { u: uRange, v: vRange } = surfaceDomain(S);
      const sign: 1 | -1 = face.sense === 'forward' ? 1 : -1;
      const nu = 36;
      const nv = 4;
      const samples: NurbsSeedSample[] = [];
      for (let i = 0; i <= nu; i++) {
        const u = uRange[0] + ((uRange[1] - uRange[0]) * i) / nu;
        for (let j = 0; j <= nv; j++) {
          const v = vRange[0] + ((vRange[1] - vRange[0]) * j) / nv;
          const ev = evaluateNurbsPointAndNormal(S, sign, u, v, uRange, vRange);
          samples.push({ u, v, p: ev.p, n: ev.n });
          if (j === Math.floor(nv / 2) && i % 3 === 0 && samplePoints.length < 512) {
            samplePoints.push(ev.p);
          }
        }
      }
      nurbs.push({ kind: 'nurbs', surface: S, sign, uRange, vRange, samples });
    }
  }

  const centerLocal: Vec3 = [
    0.5 * (bounds.min[0] + bounds.max[0]),
    0.5 * (bounds.min[1] + bounds.max[1]),
    0.5 * (bounds.min[2] + bounds.max[2]),
  ];
  const boundingRadius = 0.5 * len(span);
  const meshPositions = new Float64Array(mesh.positions);
  const meshIndices = new Uint32Array(mesh.indices);
  const bvh = triangleBvh(meshPositions, meshIndices);

  const prepared: PreparedContactBody = {
    id,
    brep,
    planes,
    cylinders,
    nurbs,
    meshPositions,
    meshIndices,
    bvh,
    samplePoints,
    centerLocal,
    boundingRadius,
    volumeMm3,
  };
  let map = preparedBodyCache.get(brep);
  if (!map) {
    map = new Map();
    preparedBodyCache.set(brep, map);
  }
  map.set(id, prepared);
  return prepared;
}

/** Extract local-space `ContactBodyInput[]` directly from an assembly `StudioDoc`. */
export function extractDocContactBodies(doc: StudioDoc): readonly ContactBodyInput[] {
  const out: ContactBodyInput[] = [];
  if (doc.nodes.length > 0 && (doc.instances?.length ?? 0) > 0) {
    try {
      const baseBreps = partBreps(doc);
      if (baseBreps.length > 0) {
        out.push({ id: 'base', brep: baseBreps[0].brep });
      }
    } catch {
      // Base part may be an empty assembly root without solid bodies.
    }
  }
  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    try {
      const breps = partBreps(inst.doc);
      if (breps.length > 0) {
        out.push({ id: inst.id, brep: breps[0].brep });
      }
    } catch {
      // Ignore non-solid helper instances.
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Exact 2D / 3D Primitive Distance & Point-in-Solid Geometry Kernels
// ---------------------------------------------------------------------------

/** Even-odd point-in-polygon parity test across outer + hole loops in a planar face's 2D frame. */
function pointInFaceLoops2D(loops: readonly PlaneFace2DLoop[], x: number, y: number): boolean {
  let inside = false;
  for (const loop of loops) {
    const pts = loop.pts2;
    const n = pts.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      const intersects = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-30) + xi);
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

/** Exact closest points between two 3D line segments P0-P1 and Q0-Q1. */
function closestPointsSegments3D(
  p0: Vec3,
  p1: Vec3,
  q0: Vec3,
  q1: Vec3,
): { readonly dist: number; readonly p: Vec3; readonly q: Vec3; readonly s: number; readonly t: number } {
  const d1 = sub(p1, p0);
  const d2 = sub(q1, q0);
  const r = sub(p0, q0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;

  if (a <= 1e-18 && e <= 1e-18) {
    return { dist: len(r), p: p0, q: q0, s: 0, t: 0 };
  }
  if (a <= 1e-18) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-18) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = Math.abs(denom) > 1e-18 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const p = add(p0, scale(d1, s));
  const q = add(q0, scale(d2, t));
  return { dist: len(sub(q, p)), p, q, s, t };
}

function closestPointOnSegment3D(pt: Vec3, a: Vec3, b: Vec3): { readonly dist: number; readonly q: Vec3 } {
  const ab = sub(b, a);
  const ab2 = dot(ab, ab);
  if (ab2 <= 1e-18) return { dist: len(sub(pt, a)), q: a };
  const t = clamp(dot(sub(pt, a), ab) / ab2, 0, 1);
  const q = add(a, scale(ab, t));
  return { dist: len(sub(pt, q)), q };
}

/** Exact closest point from 3D world point `pt` to a world-transformed bounded planar face. */
function closestPointOnWorldPlaneFace(
  pt: Vec3,
  face: PreparedPlaneFace,
  pose: ContactPose,
): { readonly dist: number; readonly q: Vec3; readonly signedPlaneDist: number; readonly inside2D: boolean; readonly worldNormal: Vec3 } {
  const oW = toWorldPoint(pose, face.origin);
  const nW = safeUnit(toWorldDir(pose, face.normal));
  const e1W = safeUnit(toWorldDir(pose, face.e1));
  const e2W = safeUnit(toWorldDir(pose, face.e2));

  const d = sub(pt, oW);
  const signedPlaneDist = dot(d, nW);
  const u = dot(d, e1W);
  const v = dot(d, e2W);

  if (pointInFaceLoops2D(face.loops, u, v)) {
    const q = sub(pt, scale(nW, signedPlaneDist));
    return { dist: Math.abs(signedPlaneDist), q, signedPlaneDist, inside2D: true, worldNormal: nW };
  }

  let bestDist = Infinity;
  let bestQ: Vec3 = oW;
  for (const edge of face.analyticEdges) {
    if (edge.kind === 'line') {
      const aw = toWorldPoint(pose, edge.a);
      const bw = toWorldPoint(pose, edge.b);
      const res = closestPointOnSegment3D(pt, aw, bw);
      if (res.dist < bestDist) {
        bestDist = res.dist;
        bestQ = res.q;
      }
    } else {
      const cArcW = toWorldPoint(pose, edge.center);
      const nArcW = safeUnit(toWorldDir(pose, edge.normal));
      const e1ArcW = safeUnit(toWorldDir(pose, edge.e1));
      const e2ArcW = safeUnit(toWorldDir(pose, edge.e2));
      const rel = sub(pt, cArcW);
      const radInPlane = sub(rel, scale(nArcW, dot(rel, nArcW)));
      const radLen = len(radInPlane);
      let qArc: Vec3;
      if (radLen > 1e-12) {
        let ang = Math.atan2(dot(radInPlane, e2ArcW), dot(radInPlane, e1ArcW));
        if (ang < 0) ang += 2 * Math.PI;
        if (edge.sweep >= 2 * Math.PI - 1e-6 || ang <= edge.sweep + 1e-6) {
          qArc = add(cArcW, scale(radInPlane, edge.radius / radLen));
        } else {
          const aw = toWorldPoint(pose, edge.a);
          const bw = toWorldPoint(pose, edge.b);
          qArc = len(sub(pt, aw)) <= len(sub(pt, bw)) ? aw : bw;
        }
      } else {
        qArc = toWorldPoint(pose, edge.a);
      }
      const dist = len(sub(pt, qArc));
      if (dist < bestDist) {
        bestDist = dist;
        bestQ = qArc;
      }
    }
  }
  return { dist: bestDist, q: bestQ, signedPlaneDist, inside2D: false, worldNormal: nW };
}

/** Exact ray-parity solid containment test in `body`'s local coordinates (3 non-axis rays for robustness). */
const CONTAINMENT_RAYS: readonly Vec3[] = [
  safeUnit([0.9173, 0.2819, 0.2811]),
  safeUnit([-0.3117, 0.8921, 0.3271]),
  safeUnit([0.2413, -0.3519, 0.9044]),
];

function isPointStrictlyInsidePreparedBody(body: PreparedContactBody, localPt: Vec3, surfaceTol = 1e-6): boolean {
  if (len(sub(localPt, body.centerLocal)) > body.boundingRadius + surfaceTol) return false;
  // Exact analytic bore/cavity exclusion: never let tessellated bore chords falsely mark a point inside an empty circular bore/slot as solid!
  for (const cyl of body.cylinders) {
    if (cyl.outward >= 0) continue;
    const d = sub(localPt, cyl.center);
    const v = dot(d, cyl.axis);
    if (v < cyl.vMin - 1e-6 || v > cyl.vMax + 1e-6) continue;
    const rad = sub(d, scale(cyl.axis, v));
    const r = len(rad);
    if (r < cyl.radius - 1e-7) {
      if (cyl.fullCircle || r <= 1e-9) return false;
      const th = Math.atan2(dot(rad, cyl.e2), dot(rad, cyl.e1));
      if (angleWithinSpan(th, cyl.thetaMin, cyl.thetaMax, 1e-3)) return false;
    }
  }
  let insideVotes = 0;
  const oBuf = new Float64Array(3);
  const dBuf = new Float64Array(3);

  for (const dir of CONTAINMENT_RAYS) {
    let hits = 0;
    let ox = localPt[0];
    let oy = localPt[1];
    let oz = localPt[2];
    dBuf[0] = dir[0];
    dBuf[1] = dir[1];
    dBuf[2] = dir[2];
    for (let guard = 0; guard < 32; guard++) {
      oBuf[0] = ox;
      oBuf[1] = oy;
      oBuf[2] = oz;
      const t = rayHit(body.bvh, oBuf, dBuf, 1e-7);
      if (!Number.isFinite(t) || t <= 0) break;
      hits++;
      const advance = t + 2e-6;
      ox += dir[0] * advance;
      oy += dir[1] * advance;
      oz += dir[2] * advance;
    }
    if (hits % 2 === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

// ---------------------------------------------------------------------------
// Pairwise Analytic Surface Distance Evaluators
// ---------------------------------------------------------------------------

interface RawContactCandidate {
  readonly signedClearanceMm: number;
  readonly penetrating: boolean;
  readonly contactPoint: Vec3;
  readonly contactNormal: Vec3;
  readonly method: ContactPairEvaluation['method'];
}

function evalCylinderVsCylinder(
  cA: PreparedCylinderFace,
  poseA: ContactPose,
  cB: PreparedCylinderFace,
  poseB: ContactPose,
): RawContactCandidate | null {
  // Two internal bores cannot collide directly as an active pair.
  if (cA.outward < 0 && cB.outward < 0) return null;

  const pA0 = toWorldPoint(poseA, add(cA.center, scale(cA.axis, cA.vMin)));
  const pA1 = toWorldPoint(poseA, add(cA.center, scale(cA.axis, cA.vMax)));
  const aA = safeUnit(toWorldDir(poseA, cA.axis));
  const cAW = toWorldPoint(poseA, cA.center);

  const pB0 = toWorldPoint(poseB, add(cB.center, scale(cB.axis, cB.vMin)));
  const pB1 = toWorldPoint(poseB, add(cB.center, scale(cB.axis, cB.vMax)));
  const aB = safeUnit(toWorldDir(poseB, cB.axis));
  const cBW = toWorldPoint(poseB, cB.center);

  const parallel = len(cross(aA, aB)) < 1e-6;

  // Case 1: External pin vs Internal cylindrical bore / slot end-cap (parallel axes)
  if (cA.outward !== cB.outward) {
    if (!parallel) return null;
    const aIsExt = cA.outward > 0;
    const ext = aIsExt ? cA : cB;
    const extPose = aIsExt ? poseA : poseB;
    const bore = aIsExt ? cB : cA;
    const borePose = aIsExt ? poseB : poseA;

    const boreC = toWorldPoint(borePose, bore.center);
    const boreA = safeUnit(toWorldDir(borePose, bore.axis));
    const extC = toWorldPoint(extPose, ext.center);
    const extA = safeUnit(toWorldDir(extPose, ext.axis));

    const extV0 = dot(sub(add(extC, scale(extA, ext.vMin)), boreC), boreA);
    const extV1 = dot(sub(add(extC, scale(extA, ext.vMax)), boreC), boreA);
    const lo = Math.max(Math.min(extV0, extV1), bore.vMin);
    const hi = Math.min(Math.max(extV0, extV1), bore.vMax);
    if (hi < lo - 1e-6) return null;

    const diff = sub(extC, boreC);
    const radial = sub(diff, scale(boreA, dot(diff, boreA)));
    const radialDist = len(radial);
    if (ext.radius >= bore.radius) return null;

    // Only apply internal-bore contact when pin center lies inside the bore's enclosing cylinder
    // AND radial direction enters the bore's angular span (e.g. semicircular slot end-cap).
    if (radialDist > bore.radius + ext.radius + 1e-4) return null;

    const e1B = safeUnit(toWorldDir(borePose, bore.e1));
    const e2B = safeUnit(toWorldDir(borePose, bore.e2));
    if (!bore.fullCircle && radialDist > 1e-9) {
      const th = Math.atan2(dot(radial, e2B), dot(radial, e1B));
      if (!angleWithinSpan(th, bore.thetaMin, bore.thetaMax, 1e-3)) return null;
    }

    const clearance = (bore.radius - ext.radius) - radialDist;
    const dirFromBoreToPin = radialDist > 1e-12 ? scale(radial, 1 / radialDist) : e1B;
    // Normal from A toward B: if A is pin and B is bore, pin hits bore along +dirFromBoreToPin.
    const normalAtoB = aIsExt ? dirFromBoreToPin : scale(dirFromBoreToPin, -1);
    const vMid = 0.5 * (lo + hi);
    const pinMid = add(boreC, add(scale(boreA, vMid), radial));
    const contactPoint = add(pinMid, scale(dirFromBoreToPin, ext.radius));

    return {
      signedClearanceMm: clearance,
      penetrating: clearance < -1e-9,
      contactPoint,
      contactNormal: normalAtoB,
      method: 'analytic-cyl-cyl',
    };
  }

  // Case 2: External cylinder vs External cylinder (e.g. eccentric cam vs roller follower, or two pins)
  if (parallel) {
    const bV0 = dot(sub(pB0, cAW), aA);
    const bV1 = dot(sub(pB1, cAW), aA);
    const lo = Math.max(cA.vMin, Math.min(bV0, bV1));
    const hi = Math.min(cA.vMax, Math.max(bV0, bV1));
    const axialGap = lo > hi ? lo - hi : 0;

    const diff = sub(cBW, cAW);
    const radial = sub(diff, scale(aA, dot(diff, aA)));
    const radialDist = len(radial);
    const radialGap = radialDist - (cA.radius + cB.radius);

    const e1A = safeUnit(toWorldDir(poseA, cA.e1));
    const e2A = safeUnit(toWorldDir(poseA, cA.e2));
    const e1B = safeUnit(toWorldDir(poseB, cB.e1));
    const e2B = safeUnit(toWorldDir(poseB, cB.e2));
    const nRad = radialDist > 1e-12 ? scale(radial, 1 / radialDist) : e1A;

    if (!cA.fullCircle) {
      const thA = Math.atan2(dot(nRad, e2A), dot(nRad, e1A));
      if (!angleWithinSpan(thA, cA.thetaMin, cA.thetaMax, 1e-3)) return null;
    }
    if (!cB.fullCircle) {
      const nB = scale(nRad, -1);
      const thB = Math.atan2(dot(nB, e2B), dot(nB, e1B));
      if (!angleWithinSpan(thB, cB.thetaMin, cB.thetaMax, 1e-3)) return null;
    }

    const vContact = axialGap === 0 ? 0.5 * (lo + hi) : clamp(0.5 * (bV0 + bV1), cA.vMin, cA.vMax);
    const ptOnAxisA = add(cAW, scale(aA, vContact));
    const contactPoint = add(ptOnAxisA, scale(nRad, cA.radius));

    if (axialGap === 0) {
      return {
        signedClearanceMm: radialGap,
        penetrating: radialGap < -1e-9,
        contactPoint,
        contactNormal: nRad,
        method: 'analytic-cyl-cyl',
      };
    }
    const dist = radialGap > 0 ? Math.hypot(radialGap, axialGap) : axialGap;
    return {
      signedClearanceMm: dist,
      penetrating: false,
      contactPoint,
      contactNormal: nRad,
      method: 'analytic-cyl-cyl',
    };
  }

  // Skew external cylinders: exact closest points between axis segments minus (R_A + R_B)
  const seg = closestPointsSegments3D(pA0, pA1, pB0, pB1);
  const diff = sub(seg.q, seg.p);
  const n = safeUnit(diff, [1, 0, 0]);
  const gap = seg.dist - (cA.radius + cB.radius);
  return {
    signedClearanceMm: gap,
    penetrating: gap < -1e-9,
    contactPoint: add(seg.p, scale(n, cA.radius)),
    contactNormal: n,
    method: 'analytic-cyl-cyl',
  };
}

function evalExternalCylinderVsPlane(
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  plane: PreparedPlaneFace,
  planePose: ContactPose,
  cylIsA: boolean,
  planeBody: PreparedContactBody,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  const p0 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMin)));
  const p1 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMax)));
  const axisW = safeUnit(toWorldDir(cylPose, cyl.axis));
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  const sinAxisPlane = Math.sqrt(Math.max(0, 1 - Math.min(1, dot(axisW, nW) ** 2)));

  // 1. Check cylinder axis segment against the bounded planar face interior (exact when axis || plane)
  const d0 = dot(sub(p0, oW), nW);
  const d1 = dot(sub(p1, oW), nW);
  const cylParallelToPlane = Math.abs(dot(axisW, nW)) < 1e-6;

  let bestGap = Infinity;
  let bestContactPt: Vec3 = p0;
  let bestNormalAtoB: Vec3 = cylIsA ? scale(nW, -1) : nW;
  let bestPenetrating = false;

  if (cylParallelToPlane) {
    // Axis is parallel to plane: every point on axis segment has identical signed height d0 above plane.
    // Check midpoint + endpoints + clipped projections onto the 2D face region.
    const radialReach = cyl.radius;
    const sampleTs = [0, 0.25, 0.5, 0.75, 1];
    let axisProjectsInside = false;
    let bestInsideP: Vec3 = add(p0, scale(sub(p1, p0), 0.5));

    for (const t of sampleTs) {
      const pt = add(p0, scale(sub(p1, p0), t));
      const rel = sub(pt, oW);
      if (pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) {
        axisProjectsInside = true;
        bestInsideP = pt;
        break;
      }
    }

    // Also check if any face boundary edge intersects the 2D projected axis segment.
    if (!axisProjectsInside) {
      for (const [ea, eb] of plane.edges3) {
        const aw = toWorldPoint(planePose, ea);
        const bw = toWorldPoint(planePose, eb);
        const aProj = sub(aw, scale(nW, dot(sub(aw, oW), nW)));
        const bProj = sub(bw, scale(nW, dot(sub(bw, oW), nW)));
        const p0Proj = sub(p0, scale(nW, d0));
        const p1Proj = sub(p1, scale(nW, d1));
        const seg = closestPointsSegments3D(p0Proj, p1Proj, aProj, bProj);
        if (seg.dist < 1e-7) {
          axisProjectsInside = true;
          bestInsideP = add(p0, scale(sub(p1, p0), seg.s));
          break;
        }
      }
    }

    if (axisProjectsInside) {
      // Only treat the outward side (or slight penetration from outward side) as active face contact;
      // deep negative d0 means cylinder is behind the opposite side of the solid.
      if (d0 >= -cyl.radius - 1e-4) {
        const gap = d0 - radialReach;
        const contactPtOnCyl = sub(bestInsideP, scale(nW, radialReach));
        const contactPtLocalPlane = toLocalPoint(planePose, contactPtOnCyl);
        const penetratesPlaneBody = gap < -1e-9 && (d0 >= 0 || isPointStrictlyInsidePreparedBody(planeBody, contactPtLocalPlane));
        if (gap >= -1e-9 || penetratesPlaneBody) {
          bestGap = gap;
          bestContactPt = contactPtOnCyl;
          bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
          bestPenetrating = penetratesPlaneBody;
        }
      }
    }
  } else {
    // Non-parallel axis: check endpoints & plane intersection point on the axis segment
    const candidates: Vec3[] = [p0, p1];
    if (d0 * d1 <= 0 && Math.abs(d1 - d0) > 1e-12) {
      const tCross = clamp(-d0 / (d1 - d0), 0, 1);
      candidates.push(add(p0, scale(sub(p1, p0), tCross)));
    }
    const radialReach = cyl.radius * sinAxisPlane;
    for (const pt of candidates) {
      const rel = sub(pt, oW);
      const sd = dot(rel, nW);
      if (sd < -radialReach - 1e-4) continue;
      if (!pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) continue;
      const gap = sd - radialReach;
      if (gap < bestGap) {
        bestGap = gap;
        bestContactPt = sub(pt, scale(nW, radialReach));
        bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
        bestPenetrating = gap < -1e-9 && sd >= -1e-6;
      }
    }
  }

  // 2. Check cylinder axis segment against all exact analytic boundary edges (lines & circular arcs) of the planar face
  for (const edge of plane.analyticEdges) {
    if (edge.kind === 'line') {
      const aw = toWorldPoint(planePose, edge.a);
      const bw = toWorldPoint(planePose, edge.b);
      const seg = closestPointsSegments3D(p0, p1, aw, bw);
      const diff = sub(seg.q, seg.p);
      const axialComp = dot(diff, axisW);
      const radVec = sub(diff, scale(axisW, axialComp));
      const radDist = len(radVec);
      let gap: number;
      let normalCylToPlane: Vec3;
      if (Math.abs(axialComp) <= 1e-7) {
        gap = radDist - cyl.radius;
        normalCylToPlane = radDist > 1e-12 ? scale(radVec, 1 / radDist) : scale(nW, -1);
      } else {
        const rGap = Math.max(0, radDist - cyl.radius);
        gap = Math.hypot(rGap, Math.abs(axialComp));
        normalCylToPlane = safeUnit(diff, scale(nW, -1));
      }
      if (gap < bestGap) {
        bestGap = gap;
        bestContactPt = seg.q;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    } else {
      // Exact analytic circular arc boundary edge (zero chord sagitta!)
      const cArcW = toWorldPoint(planePose, edge.center);
      const nArcW = safeUnit(toWorldDir(planePose, edge.normal));
      const e1ArcW = safeUnit(toWorldDir(planePose, edge.e1));
      const e2ArcW = safeUnit(toWorldDir(planePose, edge.e2));
      const p0Plane = dot(sub(p0, cArcW), nArcW);
      const p1Plane = dot(sub(p1, cArcW), nArcW);
      let tAxis = 0.5;
      if (Math.abs(p1Plane - p0Plane) > 1e-12) {
        tAxis = clamp(-p0Plane / (p1Plane - p0Plane), 0, 1);
      }
      const pNear = add(p0, scale(sub(p1, p0), tAxis));
      const rel = sub(pNear, cArcW);
      const hArc = dot(rel, nArcW);
      const radInPlane = sub(rel, scale(nArcW, hArc));
      const radLen = len(radInPlane);
      let qArc: Vec3;
      if (radLen > 1e-12) {
        let ang = Math.atan2(dot(radInPlane, e2ArcW), dot(radInPlane, e1ArcW));
        if (ang < 0) ang += 2 * Math.PI;
        if (edge.sweep >= 2 * Math.PI - 1e-6 || ang <= edge.sweep + 1e-6) {
          qArc = add(cArcW, scale(radInPlane, edge.radius / radLen));
        } else {
          const aw = toWorldPoint(planePose, edge.a);
          const bw = toWorldPoint(planePose, edge.b);
          qArc = len(sub(pNear, aw)) <= len(sub(pNear, bw)) ? aw : bw;
        }
      } else {
        qArc = toWorldPoint(planePose, edge.a);
      }
      const segPt = closestPointOnSegment3D(qArc, p0, p1);
      const diff = sub(qArc, segPt.q);
      const axialComp = dot(diff, axisW);
      const radVec = sub(diff, scale(axisW, axialComp));
      const radDist = len(radVec);
      let gap: number;
      let normalCylToPlane: Vec3;
      if (Math.abs(axialComp) <= 1e-7) {
        gap = radDist - cyl.radius;
        normalCylToPlane = radDist > 1e-12 ? scale(radVec, 1 / radDist) : scale(nW, -1);
      } else {
        const rGap = Math.max(0, radDist - cyl.radius);
        gap = Math.hypot(rGap, Math.abs(axialComp));
        normalCylToPlane = safeUnit(diff, scale(nW, -1));
      }
      if (gap < bestGap) {
        bestGap = gap;
        bestContactPt = qArc;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    }
  }

  if (!Number.isFinite(bestGap)) return null;
  return {
    signedClearanceMm: bestGap,
    penetrating: bestPenetrating,
    contactPoint: bestContactPt,
    contactNormal: safeUnit(bestNormalAtoB),
    method: 'analytic-cyl-plane',
  };
}

function evalPlaneVsPlane(
  pA: PreparedPlaneFace,
  poseA: ContactPose,
  pB: PreparedPlaneFace,
  poseB: ContactPose,
): RawContactCandidate | null {
  let bestDist = Infinity;
  let bestPtA: Vec3 = toWorldPoint(poseA, pA.origin);
  let bestPtB: Vec3 = toWorldPoint(poseB, pB.origin);
  let bestNormal: Vec3 = safeUnit(toWorldDir(poseA, pA.normal));

  // Vertices of A to bounded face B
  for (const vA of pA.vertices3) {
    const vw = toWorldPoint(poseA, vA);
    const c = closestPointOnWorldPlaneFace(vw, pB, poseB);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      bestPtA = vw;
      bestPtB = c.q;
      const diff = sub(c.q, vw);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : scale(c.worldNormal, -1);
    }
  }
  // Vertices of B to bounded face A
  for (const vB of pB.vertices3) {
    const vw = toWorldPoint(poseB, vB);
    const c = closestPointOnWorldPlaneFace(vw, pA, poseA);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      bestPtA = c.q;
      bestPtB = vw;
      const diff = sub(vw, c.q);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : c.worldNormal;
    }
  }
  // Edge-edge distances
  for (const [a0, a1] of pA.edges3) {
    const wa0 = toWorldPoint(poseA, a0);
    const wa1 = toWorldPoint(poseA, a1);
    for (const [b0, b1] of pB.edges3) {
      const wb0 = toWorldPoint(poseB, b0);
      const wb1 = toWorldPoint(poseB, b1);
      const seg = closestPointsSegments3D(wa0, wa1, wb0, wb1);
      if (seg.dist < bestDist) {
        bestDist = seg.dist;
        bestPtA = seg.p;
        bestPtB = seg.q;
        const diff = sub(seg.q, seg.p);
        bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : bestNormal;
      }
    }
  }

  if (!Number.isFinite(bestDist)) return null;
  return {
    signedClearanceMm: bestDist,
    penetrating: false,
    contactPoint: scale(add(bestPtA, bestPtB), 0.5),
    contactNormal: safeUnit(bestNormal),
    method: 'analytic-plane-plane',
  };
}

/**
 * Exact Newton-Raphson closest-point projection from a finite cylinder axis onto a NURBS surface
 * (e.g. smooth NURBS cam wall against a roller follower). Runs directly on `evaluateSurface(S, u, v)`.
 */
function evalNurbsVsExternalCylinder(
  nurbsFace: PreparedNurbsFace,
  nurbsPose: ContactPose,
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  nurbsIsA: boolean,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  // Transform cylinder axis into the NURBS body's local coordinates once so all surface evaluations are local.
  const cylP0W = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMin)));
  const cylP1W = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMax)));
  const p0L = toLocalPoint(nurbsPose, cylP0W);
  const p1L = toLocalPoint(nurbsPose, cylP1W);
  const segDir = sub(p1L, p0L);
  const segLen2 = dot(segDir, segDir);

  const projectToAxisSegment = (pt: Vec3): Vec3 => {
    if (segLen2 <= 1e-18) return p0L;
    const t = clamp(dot(sub(pt, p0L), segDir) / segLen2, 0, 1);
    return add(p0L, scale(segDir, t));
  };

  // Multi-start coarse seeding on the NURBS UV grid: pick top 4 distinct candidate seeds.
  const scored = nurbsFace.samples.map((s) => {
    const q = projectToAxisSegment(s.p);
    const diff = sub(q, s.p);
    const d = len(diff);
    const signedD = dot(diff, s.n);
    // Favor smallest Euclidean distance to the axis segment (and penalize opposite-side points less if penetrating)
    return { sample: s, dist: d, signedD };
  });
  scored.sort((a, b) => a.dist - b.dist);
  const seeds = scored.slice(0, 6);

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  let bestSignedGap = Infinity;
  let bestPtLocal: Vec3 = seeds[0]?.sample.p ?? [0, 0, 0];
  let bestNormLocal: Vec3 = seeds[0]?.sample.n ?? [0, 1, 0];

  for (const seed of seeds) {
    let u = seed.sample.u;
    let v = seed.sample.v;
    let prevDist2 = Infinity;

    for (let iter = 0; iter < 24; iter++) {
      const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
      const q = projectToAxisSegment(ev.p);
      const r = sub(ev.p, q);
      const dist2 = dot(r, r);

      // Gauss-Newton step on f(u,v) = 0.5 * ||S(u,v) - q||^2
      const gU = dot(r, ev.pu);
      const gV = dot(r, ev.pv);
      if (Math.hypot(gU, gV) < 1e-11) break;

      const hUU = dot(ev.pu, ev.pu) + 1e-10;
      const hUV = dot(ev.pu, ev.pv);
      const hVV = dot(ev.pv, ev.pv) + 1e-10;
      const det = hUU * hVV - hUV * hUV;
      if (Math.abs(det) < 1e-18) break;

      const du = -(hVV * gU - hUV * gV) / det;
      const dv = -(-hUV * gU + hUU * gV) / det;

      // Backtracking line search to guarantee monotone descent
      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 8; ls++) {
        const nu = clamp(u + step * du, u0, u1);
        const nv = clamp(v + step * dv, v0, v1);
        const pTry = evaluateSurface(nurbsFace.surface, nu, nv) as Vec3;
        const qTry = projectToAxisSegment(pTry);
        const d2Try = dot(sub(pTry, qTry), sub(pTry, qTry));
        if (d2Try < dist2 || d2Try < prevDist2) {
          u = nu;
          v = nv;
          prevDist2 = d2Try;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
    }

    const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
    const q = projectToAxisSegment(ev.p);
    const diff = sub(q, ev.p);
    const eucDist = len(diff);
    // Outward normal sign determines whether roller axis is outside (+) or inside (-) the cam wall.
    const dotN = dot(diff, ev.n);
    const signedAxisDist = dotN >= 0 ? eucDist : -eucDist;
    const signedGap = signedAxisDist - cyl.radius;

    if (signedGap < bestSignedGap) {
      bestSignedGap = signedGap;
      bestPtLocal = ev.p;
      bestNormLocal = eucDist > 1e-10 && dotN >= 0 ? scale(diff, 1 / eucDist) : ev.n;
    }
  }

  if (!Number.isFinite(bestSignedGap)) return null;
  const contactPtW = toWorldPoint(nurbsPose, bestPtLocal);
  const normNurbsToCylW = safeUnit(toWorldDir(nurbsPose, bestNormLocal));
  return {
    signedClearanceMm: bestSignedGap,
    penetrating: bestSignedGap < -1e-9,
    contactPoint: contactPtW,
    contactNormal: nurbsIsA ? normNurbsToCylW : scale(normNurbsToCylW, -1),
    method: 'analytic-nurbs',
  };
}

/**
 * Exact Newton-Raphson support-point evaluation between a NURBS surface (e.g. smooth cam)
 * and a bounded planar face (e.g. flat-faced follower).
 */
function evalNurbsVsPlane(
  nurbsFace: PreparedNurbsFace,
  nurbsPose: ContactPose,
  plane: PreparedPlaneFace,
  planePose: ContactPose,
  nurbsIsA: boolean,
  nurbsBody: PreparedContactBody,
  planeBody: PreparedContactBody,
): RawContactCandidate | null {
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  // Plane normal and origin in NURBS body's local frame
  const oL = toLocalPoint(nurbsPose, oW);
  const nL = safeUnit(toLocalDir(nurbsPose, nW));

  // We want the point S(u,v) on the NURBS surface that minimizes signed height h(u,v) = (S(u,v) - oL) · nL
  // (i.e. reaches furthest along -nL toward/into the flat-faced follower whose outward normal points toward the cam).
  // Filter to seeds whose normal opposes plane normal (dot(n_s, n_p) < 0.2) and project near the face.
  const candidates: { readonly u: number; readonly v: number; readonly h: number }[] = [];
  for (const s of nurbsFace.samples) {
    if (dot(s.n, nL) > 0.2) continue;
    const h = dot(sub(s.p, oL), nL);
    const pw = toWorldPoint(nurbsPose, s.p);
    const rel = sub(pw, oW);
    if (pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) {
      candidates.push({ u: s.u, v: s.v, h });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.h - b.h);
  const topSeeds = candidates.slice(0, 2);

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  let bestH = Infinity;
  let bestPtLocal: Vec3 = [0, 0, 0];
  let hasBest = false;

  for (const seed of topSeeds) {
    let u = seed.u;
    let v = seed.v;
    let hCur = seed.h;
    const hu = Math.max(1e-6, 1e-4 * uSpan);
    const hv = Math.max(1e-6, 1e-4 * vSpan);

    for (let iter = 0; iter < 14; iter++) {
      const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
      const gU = dot(ev.pu, nL);
      const gV = dot(ev.pv, nL);
      if (Math.hypot(gU, gV) < 1e-11) break;

      // Estimate second derivatives of h(u, v) along u and v for damped 1D/2D Newton descent
      const evUp = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, clamp(u + hu, u0, u1), v, nurbsFace.uRange, nurbsFace.vRange);
      const evUm = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, clamp(u - hu, u0, u1), v, nurbsFace.uRange, nurbsFace.vRange);
      const hUU = (dot(evUp.pu, nL) - dot(evUm.pu, nL)) / Math.max(1e-12, clamp(u + hu, u0, u1) - clamp(u - hu, u0, u1));

      const evVp = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, clamp(v + hv, v0, v1), nurbsFace.uRange, nurbsFace.vRange);
      const evVm = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, clamp(v - hv, v0, v1), nurbsFace.uRange, nurbsFace.vRange);
      const hVV = (dot(evVp.pv, nL) - dot(evVm.pv, nL)) / Math.max(1e-12, clamp(v + hv, v0, v1) - clamp(v - hv, v0, v1));

      const du = hUU > 1e-9 ? -gU / hUU : -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
      const dv = hVV > 1e-9 ? -gV / hVV : -gV * (0.05 * vSpan) / Math.max(1, Math.abs(gV));

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 10; ls++) {
        const nu = clamp(u + step * du, u0, u1);
        const nv = clamp(v + step * dv, v0, v1);
        const evTry = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, nu, nv, nurbsFace.uRange, nurbsFace.vRange);
        if (dot(evTry.n, nL) > 0.2) {
          step *= 0.5;
          continue;
        }
        const hTry = dot(sub(evTry.p, oL), nL);
        const pwTry = toWorldPoint(nurbsPose, evTry.p);
        const relTry = sub(pwTry, oW);
        if (hTry < hCur && pointInFaceLoops2D(plane.loops, dot(relTry, e1W), dot(relTry, e2W))) {
          u = nu;
          v = nv;
          hCur = hTry;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
    }

    const evFinal = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
    if (dot(evFinal.n, nL) <= 0.2 && hCur < bestH) {
      bestH = hCur;
      bestPtLocal = evFinal.p;
      hasBest = true;
    }
  }

  if (!hasBest || !Number.isFinite(bestH)) return null;
  const contactPtW = toWorldPoint(nurbsPose, bestPtLocal);
  if (bestH < -1e-9) {
    // Reject non-facing planes on the far side of the solid (where NURBS lies behind the plane
    // without touching or overlapping the plane solid at all), and reject orthogonal/far-side faces
    // of `planeBody` when `contactPtW` entered through a strictly closer boundary face of `planeBody`.
    const projOnPlaneW = sub(contactPtW, scale(nW, bestH));
    const penetratesPlaneSolid = isPointStrictlyInsidePreparedBody(planeBody, toLocalPoint(planePose, contactPtW));
    const planeInsideNurbs = isPointStrictlyInsidePreparedBody(nurbsBody, toLocalPoint(nurbsPose, projOnPlaneW));
    if (!penetratesPlaneSolid && !planeInsideNurbs) return null;
    if (!planeInsideNurbs) {
      const depth = -bestH;
      for (const otherPlane of planeBody.planes) {
        if (otherPlane === plane) continue;
        const cOther = closestPointOnWorldPlaneFace(contactPtW, otherPlane, planePose);
        if (cOther.inside2D && cOther.signedPlaneDist < 0 && -cOther.signedPlaneDist < depth - 1e-5) {
          return null;
        }
      }
    }
  }
  return {
    signedClearanceMm: bestH,
    penetrating: bestH < -1e-9,
    contactPoint: contactPtW,
    contactNormal: nurbsIsA ? scale(nW, -1) : nW,
    method: 'analytic-nurbs',
  };
}

/**
 * Evaluate exact signed clearance, contact point, and contact normal between two prepared
 * B-Rep bodies at arbitrary 3D rigid poses `(poseA, poseB)` using exact analytic surface geometry.
 */
export function evaluateBrepContactPair(
  bodyA: PreparedContactBody,
  poseA: ContactPose,
  bodyB: PreparedContactBody,
  poseB: ContactPose,
): ContactPairEvaluation {
  const pair: ContactSetPair = [bodyA.id, bodyB.id];

  let bestPositive: RawContactCandidate | null = null;
  let bestPenetrating: RawContactCandidate | null = null;

  const record = (cand: RawContactCandidate | null): void => {
    if (!cand || !Number.isFinite(cand.signedClearanceMm)) return;
    if (cand.penetrating && cand.signedClearanceMm < 0) {
      if (!bestPenetrating || cand.signedClearanceMm < bestPenetrating.signedClearanceMm) {
        bestPenetrating = cand;
      }
    } else if (!bestPositive || cand.signedClearanceMm < bestPositive.signedClearanceMm) {
      bestPositive = cand;
    }
  };

  // 1. Cylinder <-> Cylinder (exact parallel/skew external & internal bore/slot walls)
  for (const cA of bodyA.cylinders) {
    for (const cB of bodyB.cylinders) {
      record(evalCylinderVsCylinder(cA, poseA, cB, poseB));
    }
  }

  // 2. External Cylinder <-> Bounded Planar Face (exact arm-stop-pin, flat-follower-eccentric-cam, pin-slot walls)
  for (const cA of bodyA.cylinders) {
    for (const pB of bodyB.planes) {
      record(evalExternalCylinderVsPlane(cA, poseA, pB, poseB, true, bodyB));
    }
  }
  for (const cB of bodyB.cylinders) {
    for (const pA of bodyA.planes) {
      record(evalExternalCylinderVsPlane(cB, poseB, pA, poseA, false, bodyA));
    }
  }

  // 3. NURBS Surface <-> External Cylinder & Bounded Planar Face (smooth NURBS cams!)
  for (const nA of bodyA.nurbs) {
    for (const cB of bodyB.cylinders) {
      record(evalNurbsVsExternalCylinder(nA, poseA, cB, poseB, true));
    }
    for (const pB of bodyB.planes) {
      record(evalNurbsVsPlane(nA, poseA, pB, poseB, true, bodyA, bodyB));
    }
  }
  for (const nB of bodyB.nurbs) {
    for (const cA of bodyA.cylinders) {
      record(evalNurbsVsExternalCylinder(nB, poseB, cA, poseA, false));
    }
    for (const pA of bodyA.planes) {
      record(evalNurbsVsPlane(nB, poseB, pA, poseA, false, bodyB, bodyA));
    }
  }

  // 4. Bounded Planar Face <-> Bounded Planar Face (polyhedral stops, stepped blocks, ratchets)
  for (const pA of bodyA.planes) {
    for (const pB of bodyB.planes) {
      record(evalPlaneVsPlane(pA, poseA, pB, poseB));
    }
  }

  // 5. General point-in-solid penetration verification (catches planar-vs-planar or corner penetration!)
  if (!bestPenetrating) {
    let maxDepth = 0;
    let penPt: Vec3 | null = null;
    let penNormal: Vec3 = [1, 0, 0];

    for (const sA of bodyA.samplePoints) {
      const pW = toWorldPoint(poseA, sA);
      const pInB = toLocalPoint(poseB, pW);
      if (isPointStrictlyInsidePreparedBody(bodyB, pInB)) {
        // Estimate signed depth to closest planar/cylindrical face of B
        let nearest = Infinity;
        let nB: Vec3 = [1, 0, 0];
        for (const fB of bodyB.planes) {
          const c = closestPointOnWorldPlaneFace(pW, fB, poseB);
          if (c.dist < nearest) {
            nearest = c.dist;
            nB = scale(c.worldNormal, -1);
          }
        }
        for (const cB of bodyB.cylinders) {
          const cW = toWorldPoint(poseB, cB.center);
          const aW = safeUnit(toWorldDir(poseB, cB.axis));
          const diff = sub(pW, cW);
          const rad = sub(diff, scale(aW, dot(diff, aW)));
          const d = Math.abs(cB.radius - len(rad));
          if (d < nearest) {
            nearest = d;
            nB = scale(safeUnit(rad), -cB.outward);
          }
        }
        const depth = Number.isFinite(nearest) && nearest > 1e-7 ? nearest : 1e-4;
        if (depth > maxDepth) {
          maxDepth = depth;
          penPt = pW;
          penNormal = nB;
        }
      }
    }

    for (const sB of bodyB.samplePoints) {
      const pW = toWorldPoint(poseB, sB);
      const pInA = toLocalPoint(poseA, pW);
      if (isPointStrictlyInsidePreparedBody(bodyA, pInA)) {
        let nearest = Infinity;
        let nA: Vec3 = [1, 0, 0];
        for (const fA of bodyA.planes) {
          const c = closestPointOnWorldPlaneFace(pW, fA, poseA);
          if (c.dist < nearest) {
            nearest = c.dist;
            nA = c.worldNormal;
          }
        }
        for (const cA of bodyA.cylinders) {
          const cW = toWorldPoint(poseA, cA.center);
          const aW = safeUnit(toWorldDir(poseA, cA.axis));
          const diff = sub(pW, cW);
          const rad = sub(diff, scale(aW, dot(diff, aW)));
          const d = Math.abs(cA.radius - len(rad));
          if (d < nearest) {
            nearest = d;
            nA = scale(safeUnit(rad), cA.outward);
          }
        }
        const depth = Number.isFinite(nearest) && nearest > 1e-7 ? nearest : 1e-4;
        if (depth > maxDepth) {
          maxDepth = depth;
          penPt = pW;
          penNormal = nA;
        }
      }
    }

    if (penPt !== null && maxDepth > 0) {
      const fallbackMethod = (bestPositive as RawContactCandidate | null)?.method ?? 'brep-mesh';
      bestPenetrating = {
        signedClearanceMm: -maxDepth,
        penetrating: true,
        contactPoint: penPt,
        contactNormal: safeUnit(penNormal),
        method: fallbackMethod,
      };
    }
  }

  const chosen = bestPenetrating ?? bestPositive;
  if (!chosen) {
    return {
      pair,
      signedClearanceMm: Infinity,
      penetrating: false,
      contactPoint: toWorldPoint(poseA, bodyA.centerLocal),
      contactNormal: [1, 0, 0],
      method: 'brep-mesh',
    };
  }
  return {
    pair,
    signedClearanceMm: chosen.signedClearanceMm,
    penetrating: chosen.penetrating,
    contactPoint: chosen.contactPoint,
    contactNormal: chosen.contactNormal,
    method: chosen.method,
  };
}

/**
 * Measure exact 3D B-Rep intersection volume (mm^3) between two solids at their world poses
 * using the kernel's `booleanAnalytic(..., 'intersection')` and `brepMassProperties`.
 * Returns `0` when the solids are disjoint or tangent with zero overlap volume.
 */
export function measureBrepInterferenceVolumeMm3(
  brepA: Brep,
  poseA: ContactPose,
  brepB: Brep,
  poseB: ContactPose,
): number {
  try {
    const worldA = transformBrep(brepA, { matrix: [...poseA.matrix], offset: [...poseA.position] });
    const worldB = transformBrep(brepB, { matrix: [...poseB.matrix], offset: [...poseB.position] });
    const bA = brepEnclosingBounds(worldA);
    const bB = brepEnclosingBounds(worldB);
    for (let k = 0; k < 3; k++) {
      if (bA.max[k] < bB.min[k] - 1e-7 || bB.max[k] < bA.min[k] - 1e-7) return 0;
    }
    const inter = booleanAnalytic(worldA, worldB, 'intersection', { id: 'contact_inter_check' });
    if (!inter || inter.faces.length === 0) return 0;
    const mp = brepMassProperties(inter, 2.7);
    return Number.isFinite(mp.volume) && mp.volume > 0 ? mp.volume : 0;
  } catch {
    // Disjoint / tangent non-overlapping solids cause empty-intersection refusal -> volume 0.
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Mechanism Contact-Stop Sweep Solver
// ---------------------------------------------------------------------------

function poseOfBody(poses: readonly SolvedBodyPose[], id: string): ContactPose | null {
  const p = poses.find(s => s.id === id);
  return p ? { position: p.position, matrix: p.matrix } : null;
}

function validateMechanismBodiesAndJoints(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
): ContactDiagnostic | null {
  if (!Array.isArray(bodies) || bodies.length === 0) {
    return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Contact solver requires at least one mechanism body.' };
  }
  const bodyIds = new Set<string>();
  for (const b of bodies) {
    if (!b || typeof b.id !== 'string' || !b.id.trim()) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Every mechanism body must have a non-empty id.' };
    }
    if (!isFiniteVec3(b.position) || !isFiniteVec3(b.rotation)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Body "${b.id}" has non-finite position or rotation.` };
    }
    bodyIds.add(b.id);
  }
  for (const j of joints) {
    if (!j || typeof j.id !== 'string' || !j.id.trim()) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Every mechanism joint must have a non-empty id.' };
    }
    if (!bodyIds.has(j.bodyA) || !bodyIds.has(j.bodyB)) {
      return { code: 'UNKNOWN_BODY', severity: 'error', message: `Joint "${j.id}" references unknown body "${!bodyIds.has(j.bodyA) ? j.bodyA : j.bodyB}".` };
    }
    if (
      !isFiniteVec3(j.frameA.origin) || !isFiniteVec3(j.frameA.xAxis) || !isFiniteVec3(j.frameA.zAxis)
      || !isFiniteVec3(j.frameB.origin) || !isFiniteVec3(j.frameB.xAxis) || !isFiniteVec3(j.frameB.zAxis)
    ) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite connector frame coordinates.` };
    }
    if (len(j.frameA.zAxis) <= 1e-12 || len(j.frameB.zAxis) <= 1e-12) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: `Joint "${j.id}" has a zero-length connector axis.` };
    }
    if (j.angleDeg !== undefined && !isFiniteNumber(j.angleDeg)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite angleDeg.` };
    }
    if (j.positionMm !== undefined && !isFiniteNumber(j.positionMm)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite positionMm.` };
    }
  }
  return null;
}

function solveMechanismAtDriver(
  baseBodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  driver: { readonly jointId: string; readonly parameter: 'angleDeg' | 'positionMm'; readonly value: number },
  solveOptions?: MechanismSolveOptions,
) {
  const stepJoints = joints.map((j) => {
    if (j.id !== driver.jointId) return j;
    return driver.parameter === 'angleDeg' ? { ...j, angleDeg: driver.value } : { ...j, positionMm: driver.value };
  });
  return solveClosedLoopMechanism(baseBodies, stepJoints, solveOptions);
}

function evaluateAllContactPairsAtPoses(
  pairs: readonly ContactSetPair[],
  preparedById: ReadonlyMap<string, PreparedContactBody>,
  poses: readonly SolvedBodyPose[],
): { readonly minEval: ContactPairEvaluation | null; readonly allEvals: ContactPairEvaluation[] } {
  const allEvals: ContactPairEvaluation[] = [];
  let minEval: ContactPairEvaluation | null = null;
  for (const pair of pairs) {
    const bodyA = preparedById.get(pair[0]);
    const bodyB = preparedById.get(pair[1]);
    const poseA = poseOfBody(poses, pair[0]);
    const poseB = poseOfBody(poses, pair[1]);
    if (!bodyA || !bodyB || !poseA || !poseB) continue;
    const ev = evaluateBrepContactPair(bodyA, poseA, bodyB, poseB);
    allEvals.push(ev);
    if (!minEval || ev.signedClearanceMm < minEval.signedClearanceMm) {
      minEval = ev;
    }
  }
  return { minEval, allEvals };
}

/**
 * Sweep a driven mechanism joint from `driver.start` to `driver.end` with physical contact-stop
 * enforcement over active Contact Sets. Uses exact B-Rep analytic surface distance + bracketed
 * secant/bisection root finding to locate the first physical contact point without penetration.
 * Never throws on non-finite, degenerate, or non-contacting inputs.
 */
export function solveContactStopSweep(input: ContactStopSweepInput): ContactStopSweepResult {
  const diagnostics: ContactDiagnostic[] = [];
  const driverParam = input?.driver?.parameter ?? 'angleDeg';
  const fail = (status: ContactStopSweepResult['status'], diag: ContactDiagnostic): ContactStopSweepResult => ({
    ok: status === 'disabled' || status === 'no-contact',
    status,
    stopped: false,
    driverParameter: driverParam,
    stopValue: isFiniteNumber(input?.driver?.start) ? input.driver.start : 0,
    ...(driverParam === 'angleDeg' && isFiniteNumber(input?.driver?.start)
      ? { stopAngleRad: (input.driver.start * Math.PI) / 180 }
      : {}),
    contactPair: null,
    contactPoint: null,
    contactNormal: null,
    signedClearanceMm: Infinity,
    interferenceVolumeMm3: 0,
    poses: [],
    steps: [],
    diagnostics: [...diagnostics, diag],
  });

  if (!input || !input.driver) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Missing contact-stop sweep input or driver.' });
  }
  if (!isFiniteNumber(input.driver.start) || !isFiniteNumber(input.driver.end)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Driver start and end must be finite numbers.' });
  }
  if (input.driver.parameter !== 'angleDeg' && input.driver.parameter !== 'positionMm') {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Driver parameter must be "angleDeg" or "positionMm".' });
  }
  const clearanceMm = input.clearanceMm ?? input.doc?.contactSets?.clearanceMm ?? 0;
  if (!isFiniteNumber(clearanceMm) || clearanceMm < 0) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'clearanceMm must be a finite number >= 0.' });
  }
  const paramTol = input.parameterTolerance ?? 1e-8;
  if (!isFiniteNumber(paramTol) || !(paramTol > 0)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'parameterTolerance must be a finite positive number.' });
  }
  const totalSteps = input.steps ?? 48;
  if (!isFiniteNumber(totalSteps) || totalSteps < 1 || !Number.isInteger(totalSteps)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'steps must be a positive integer.' });
  }

  const mechDiag = validateMechanismBodiesAndJoints(input.bodies, input.joints);
  if (mechDiag) return fail('invalid', mechDiag);

  if (!input.joints.some(j => j.id === input.driver.jointId)) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: `Driver joint "${input.driver.jointId}" was not found in mechanism joints.`,
    });
  }

  // Resolve contact pairs from explicit input or doc.contactSets
  let activePairs: readonly ContactSetPair[];
  if (input.contactPairs !== undefined) {
    activePairs = input.contactPairs;
  } else if (input.doc) {
    if (!input.doc.contactSets?.enabled) {
      return fail('disabled', {
        code: 'CONTACT_SETS_DISABLED',
        severity: 'info',
        message: 'Document contactSets are disabled; no contact pairs were evaluated.',
      });
    }
    activePairs = resolveActiveContactPairs(input.doc, input.bodies.map(b => b.id));
  } else {
    activePairs = [];
  }

  if (activePairs.length === 0) {
    return fail('no-contact', {
      code: 'NO_CONTACT',
      severity: 'info',
      message: 'No active contact pairs were provided.',
    });
  }

  const bodyIdSet = new Set(input.bodies.map(b => b.id));
  const preparedById = new Map<string, PreparedContactBody>();
  for (const g of input.geometries ?? []) {
    if (!g || typeof g.id !== 'string' || !g.id.trim()) continue;
    const prep = prepareContactBody(g.id, g.brep);
    if (!prep) {
      return fail('invalid', {
        code: 'DEGENERATE_GEOMETRY',
        severity: 'error',
        message: `Geometry for body "${g.id}" is empty or degenerate.`,
      });
    }
    preparedById.set(g.id, prep);
  }

  for (const pair of activePairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1]) {
      return fail('invalid', {
        code: 'INVALID_CONTACT_PAIR',
        severity: 'error',
        message: `Invalid contact pair ${JSON.stringify(pair)}.`,
      });
    }
    if (!bodyIdSet.has(pair[0]) || !bodyIdSet.has(pair[1])) {
      return fail('invalid', {
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `Contact pair [${pair[0]}, ${pair[1]}] references an unknown mechanism body.`,
        pair,
      });
    }
    if (!preparedById.has(pair[0]) || !preparedById.has(pair[1])) {
      return fail('invalid', {
        code: 'DEGENERATE_GEOMETRY',
        severity: 'error',
        message: `Contact pair [${pair[0]}, ${pair[1]}] is missing B-Rep geometry.`,
        pair,
      });
    }
  }

  let warmBodies: MechanismBody[] = input.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const sweepSteps: ContactStopSweepStep[] = [];
  const startVal = input.driver.start;
  const endVal = input.driver.end;

  let prevVal = startVal;
  let prevClearance = Infinity;
  let prevWarm = warmBodies;
  let prevPoses: readonly SolvedBodyPose[] = [];
  let minClearanceOverall = Infinity;
  let closestOverall: ContactPairEvaluation | null = null;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const val = startVal + (endVal - startVal) * u;
    const solved = solveMechanismAtDriver(warmBodies, input.joints, {
      jointId: input.driver.jointId,
      parameter: driverParam,
      value: val,
    }, input.solveOptions);

    if (!solved.converged) {
      diagnostics.push({
        code: 'MECHANISM_NON_CONVERGENT',
        severity: 'warning',
        stepIndex: i,
        message: `Mechanism solver residual ${solved.maxResidual.toExponential(2)} at step ${i} (${driverParam}=${val}).`,
      });
    }

    const { minEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, solved.poses);
    const signedClearance = minEval ? minEval.signedClearanceMm : Infinity;
    const margin = signedClearance - clearanceMm;

    sweepSteps.push({
      stepIndex: i,
      driverValue: val,
      poses: solved.poses,
      minSignedClearanceMm: signedClearance,
      closestPair: minEval ? minEval.pair : null,
    });

    if (minEval && signedClearance < minClearanceOverall) {
      minClearanceOverall = signedClearance;
      closestOverall = minEval;
    }

    // Check initial penetration at step 0
    if (i === 0 && margin < -1e-6) {
      const vol = input.verifyInterferenceVolume !== false && minEval
        ? measureBrepInterferenceVolumeMm3(
            preparedById.get(minEval.pair[0])!.brep,
            poseOfBody(solved.poses, minEval.pair[0])!,
            preparedById.get(minEval.pair[1])!.brep,
            poseOfBody(solved.poses, minEval.pair[1])!,
          )
        : 0;
      diagnostics.push({
        code: 'INITIAL_PENETRATION',
        severity: 'error',
        stepIndex: 0,
        pair: minEval?.pair,
        message: `Contact pair ${minEval ? `[${minEval.pair[0]}, ${minEval.pair[1]}]` : ''} is already penetrating at start (${signedClearance.toFixed(6)} mm).`,
      });
      return {
        ok: false,
        status: 'initial-penetration',
        stopped: true,
        driverParameter: driverParam,
        stopValue: startVal,
        ...(driverParam === 'angleDeg' ? { stopAngleRad: (startVal * Math.PI) / 180 } : {}),
        contactPair: minEval?.pair ?? null,
        contactPoint: minEval?.contactPoint ?? null,
        contactNormal: minEval?.contactNormal ?? null,
        signedClearanceMm: signedClearance,
        interferenceVolumeMm3: vol,
        poses: solved.poses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    // Detect first bracketed crossing [prevVal, val] where margin drops below 0
    if (i > 0 && margin <= 0) {
      let loVal = prevVal;
      let hiVal = val;
      let fLo = prevClearance - clearanceMm;
      let fHi = margin;
      let loWarm = prevWarm;
      let bestEval: ContactPairEvaluation | null = minEval;

      for (let iter = 0; iter < 60; iter++) {
        if (Math.abs(hiVal - loVal) <= paramTol && fLo >= 0 && fLo <= 1e-6) break;
        if (Math.abs(hiVal - loVal) <= paramTol * 0.1) break;

        // Safeguarded secant-bisection step
        let midVal = 0.5 * (loVal + hiVal);
        if (iter > 1 && fLo > 0 && fHi < 0 && Math.abs(fLo - fHi) > 1e-12) {
          const secant = loVal + (hiVal - loVal) * (fLo / (fLo - fHi));
          const span = Math.abs(hiVal - loVal);
          const marginBand = 0.1 * span;
          const minV = Math.min(loVal, hiVal) + marginBand;
          const maxV = Math.max(loVal, hiVal) - marginBand;
          if (secant >= minV && secant <= maxV) {
            midVal = secant;
          }
        }

        const midSolved = solveMechanismAtDriver(loWarm, input.joints, {
          jointId: input.driver.jointId,
          parameter: driverParam,
          value: midVal,
        }, input.solveOptions);
        const { minEval: midEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, midSolved.poses);
        const fMid = (midEval ? midEval.signedClearanceMm : Infinity) - clearanceMm;

        if (fMid >= 0) {
          loVal = midVal;
          fLo = fMid;
          if (midSolved.converged) {
            const pm = new Map(midSolved.poses.map(p => [p.id, p]));
            loWarm = loWarm.map(b => {
              const p = pm.get(b.id)!;
              return { ...b, position: [...p.position], rotation: [...p.rotation] };
            });
          }
          if (midEval) bestEval = midEval;
        } else {
          hiVal = midVal;
          fHi = fMid;
          if (midEval) bestEval = midEval;
        }
      }

      // Final evaluation strictly on the non-penetrating side `loVal`
      const finalSolved = solveMechanismAtDriver(loWarm, input.joints, {
        jointId: input.driver.jointId,
        parameter: driverParam,
        value: loVal,
      }, input.solveOptions);
      const { minEval: finalEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, finalSolved.poses);
      const reportEval = finalEval ?? bestEval;

      const interferenceVol = input.verifyInterferenceVolume !== false && reportEval
        ? measureBrepInterferenceVolumeMm3(
            preparedById.get(reportEval.pair[0])!.brep,
            poseOfBody(finalSolved.poses, reportEval.pair[0])!,
            preparedById.get(reportEval.pair[1])!.brep,
            poseOfBody(finalSolved.poses, reportEval.pair[1])!,
          )
        : 0;

      diagnostics.push({
        code: 'CONTACT_STOPPED',
        severity: 'info',
        stepIndex: i,
        pair: reportEval?.pair,
        message: `Motion stopped at ${driverParam}=${loVal.toFixed(6)} on contact pair ${reportEval ? `[${reportEval.pair[0]}, ${reportEval.pair[1]}]` : ''}.`,
      });

      return {
        ok: true,
        status: 'stopped',
        stopped: true,
        driverParameter: driverParam,
        stopValue: loVal,
        ...(driverParam === 'angleDeg' ? { stopAngleRad: (loVal * Math.PI) / 180 } : {}),
        contactPair: reportEval?.pair ?? null,
        contactPoint: reportEval?.contactPoint ?? null,
        contactNormal: reportEval?.contactNormal ?? null,
        signedClearanceMm: reportEval?.signedClearanceMm ?? 0,
        interferenceVolumeMm3: interferenceVol,
        poses: finalSolved.poses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    prevVal = val;
    prevClearance = signedClearance;
    prevPoses = solved.poses;
    if (solved.converged) {
      const pm = new Map(solved.poses.map(p => [p.id, p]));
      warmBodies = warmBodies.map(b => {
        const p = pm.get(b.id)!;
        return { ...b, position: [...p.position], rotation: [...p.rotation] };
      });
    }
    prevWarm = warmBodies;
  }

  diagnostics.push({
    code: 'NO_CONTACT',
    severity: 'info',
    message: `No physical contact occurred across ${driverParam} in [${startVal}, ${endVal}] (min clearance ${minClearanceOverall.toFixed(6)} mm).`,
  });
  return {
    ok: true,
    status: 'no-contact',
    stopped: false,
    driverParameter: driverParam,
    stopValue: endVal,
    ...(driverParam === 'angleDeg' ? { stopAngleRad: (endVal * Math.PI) / 180 } : {}),
    contactPair: closestOverall?.pair ?? null,
    contactPoint: closestOverall?.contactPoint ?? null,
    contactNormal: closestOverall?.contactNormal ?? null,
    signedClearanceMm: minClearanceOverall,
    interferenceVolumeMm3: 0,
    poses: prevPoses,
    steps: sweepSteps,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Cam-Follower 1-Revolution Physical Contact Sweep Solver
// ---------------------------------------------------------------------------

/**
 * Solve a cam-follower contact sweep (e.g. 0..360 deg full revolution): at each cam angle,
 * finds the exact non-penetrating follower coordinate (`positionMm` or `angleDeg`) maintaining
 * physical surface contact against the cam's exact B-Rep geometry (cylindrical or NURBS lobe).
 * Never throws on non-finite, degenerate, or non-contacting inputs.
 */
export function solveCamFollowerContactSweep(input: CamFollowerSweepInput): CamFollowerSweepResult {
  const diagnostics: ContactDiagnostic[] = [];
  const fail = (status: CamFollowerSweepResult['status'], diag: ContactDiagnostic): CamFollowerSweepResult => ({
    ok: status === 'disabled' || status === 'no-contact',
    status,
    steps: [],
    minFollowerValue: 0,
    maxFollowerValue: 0,
    totalLift: 0,
    maxPressureAngleDeg: 0,
    maxInterferenceVolumeMm3: 0,
    diagnostics: [...diagnostics, diag],
  });

  if (!input) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Missing cam-follower sweep input.' });
  }
  if (input.doc && !input.doc.contactSets?.enabled) {
    return fail('disabled', {
      code: 'CONTACT_SETS_DISABLED',
      severity: 'info',
      message: 'Document contactSets are disabled.',
    });
  }
  if (
    !Array.isArray(input.followerRange)
    || input.followerRange.length !== 2
    || !isFiniteNumber(input.followerRange[0])
    || !isFiniteNumber(input.followerRange[1])
    || input.followerRange[0] === input.followerRange[1]
  ) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerRange must be two distinct finite numbers [min, max].' });
  }
  const [camStart, camEnd] = input.camAngleRangeDeg ?? [0, 360];
  if (!isFiniteNumber(camStart) || !isFiniteNumber(camEnd)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'camAngleRangeDeg must contain finite numbers.' });
  }
  const totalSteps = input.steps ?? 72;
  if (!isFiniteNumber(totalSteps) || totalSteps < 1 || !Number.isInteger(totalSteps)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'steps must be a positive integer.' });
  }
  const clearanceMm = input.clearanceMm ?? input.doc?.contactSets?.clearanceMm ?? 0;
  if (!isFiniteNumber(clearanceMm) || clearanceMm < 0) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'clearanceMm must be a finite number >= 0.' });
  }
  const fTol = input.followerTolerance ?? 1e-7;
  if (!isFiniteNumber(fTol) || !(fTol > 0)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerTolerance must be a finite positive number.' });
  }

  const mechDiag = validateMechanismBodiesAndJoints(input.bodies, input.joints);
  if (mechDiag) return fail('invalid', mechDiag);

  const camJoint = input.joints.find(j => j.id === input.camJointId);
  const followerJoint = input.joints.find(j => j.id === input.followerJointId);
  if (!camJoint || !followerJoint) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: `Cam joint "${input.camJointId}" or follower joint "${input.followerJointId}" not found.`,
    });
  }

  if (input.camBodyId === input.followerBodyId) {
    return fail('invalid', {
      code: 'INVALID_CONTACT_PAIR',
      severity: 'error',
      message: 'camBodyId and followerBodyId must be distinct bodies.',
    });
  }

  if (input.doc) {
    const activePairs = resolveActiveContactPairs(input.doc, input.bodies.map(b => b.id));
    const camPairKey = canonicalContactPairKey(input.camBodyId, input.followerBodyId);
    if (!activePairs.some(([a, b]) => canonicalContactPairKey(a, b) === camPairKey)) {
      return fail('no-contact', {
        code: 'NO_CONTACT',
        severity: 'info',
        pair: [input.camBodyId, input.followerBodyId],
        message: `Contact pair ["${input.camBodyId}", "${input.followerBodyId}"] is not active in document contactSets.`,
      });
    }
  }

  const camGeom = input.geometries.find(g => g.id === input.camBodyId);
  const folGeom = input.geometries.find(g => g.id === input.followerBodyId);
  if (!camGeom || !folGeom) {
    return fail('invalid', {
      code: 'UNKNOWN_BODY',
      severity: 'error',
      message: 'Missing B-Rep geometry for camBodyId or followerBodyId.',
    });
  }
  const prepCam = prepareContactBody(input.camBodyId, camGeom.brep);
  const prepFol = prepareContactBody(input.followerBodyId, folGeom.brep);
  if (!prepCam || !prepFol) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: 'Cam or follower B-Rep geometry is degenerate.',
    });
  }

  const [fMin, fMax] = input.followerRange;
  const evalAt = (warm: readonly MechanismBody[], camAngleDeg: number, followerVal: number) => {
    const stepJoints = input.joints.map((j) => {
      if (j.id === input.camJointId) return { ...j, angleDeg: camAngleDeg };
      if (j.id === input.followerJointId) {
        return input.followerParameter === 'positionMm'
          ? { ...j, positionMm: followerVal }
          : { ...j, angleDeg: followerVal };
      }
      return j;
    });
    const solved = solveClosedLoopMechanism(warm, stepJoints, input.solveOptions);
    const poseCam = poseOfBody(solved.poses, input.camBodyId)!;
    const poseFol = poseOfBody(solved.poses, input.followerBodyId)!;
    const ev = evaluateBrepContactPair(prepCam, poseCam, prepFol, poseFol);
    return { solved, ev };
  };

  let warmBodies: MechanismBody[] = input.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const steps: CamFollowerSweepStep[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;
  let maxPressureAngleDeg = 0;
  let maxInterferenceVolumeMm3 = 0;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const camAngleDeg = camStart + (camEnd - camStart) * u;

    // Bracket contact along followerRange: fMin penetrates (g < clearanceMm), fMax is separated (g >= clearanceMm).
    const atMin = evalAt(warmBodies, camAngleDeg, fMin);
    const atMax = evalAt(warmBodies, camAngleDeg, fMax);
    let gMin = atMin.ev.signedClearanceMm - clearanceMm;
    let gMax = atMax.ev.signedClearanceMm - clearanceMm;

    let loVal = fMin;
    let hiVal = fMax;

    // Handle reversed sign convention (if fMin is separated and fMax penetrates)
    if (gMin >= 0 && gMax < 0) {
      loVal = fMax;
      hiVal = fMin;
      const tmp = gMin;
      gMin = gMax;
      gMax = tmp;
    }

    if (!(gMin < 0 && gMax >= 0)) {
      // Try intermediate scan to find a penetrating sample if fMin overshot completely through the cam
      let foundBracket = false;
      const probeN = 16;
      for (let p = 1; p < probeN; p++) {
        const probeVal = fMin + ((fMax - fMin) * p) / probeN;
        const probe = evalAt(warmBodies, camAngleDeg, probeVal);
        const gProbe = probe.ev.signedClearanceMm - clearanceMm;
        if (gProbe < 0 && gMax >= 0) {
          loVal = probeVal;
          hiVal = fMax;
          gMin = gProbe;
          foundBracket = true;
          break;
        }
      }
      if (!foundBracket) {
        return fail('no-contact', {
          code: 'NO_CONTACT',
          severity: 'warning',
          stepIndex: i,
          pair: [input.camBodyId, input.followerBodyId],
          message: `Follower range [${fMin}, ${fMax}] does not bracket contact at camAngleDeg=${camAngleDeg.toFixed(2)}.`,
        });
      }
    }

    // Invariant: loVal has g < 0 (penetrating), hiVal has g >= 0 (non-penetrating).
    let bestSolved = atMax.solved;
    let bestEval = atMax.ev;

    for (let iter = 0; iter < 56; iter++) {
      if (Math.abs(hiVal - loVal) <= fTol && gMax >= 0 && gMax <= 1e-6) break;
      if (Math.abs(hiVal - loVal) <= fTol * 0.1) break;

      let midVal = 0.5 * (loVal + hiVal);
      if (iter > 1 && gMin < 0 && gMax > 0 && Math.abs(gMax - gMin) > 1e-12) {
        const sec = loVal + (hiVal - loVal) * (-gMin / (gMax - gMin));
        const band = 0.1 * Math.abs(hiVal - loVal);
        const a = Math.min(loVal, hiVal) + band;
        const b = Math.max(loVal, hiVal) - band;
        if (sec >= a && sec <= b) midVal = sec;
      }

      const mid = evalAt(warmBodies, camAngleDeg, midVal);
      const gMid = mid.ev.signedClearanceMm - clearanceMm;
      if (gMid >= 0) {
        hiVal = midVal;
        gMax = gMid;
        bestSolved = mid.solved;
        bestEval = mid.ev;
      } else {
        loVal = midVal;
        gMin = gMid;
      }
    }

    // Final non-penetrating pose at `hiVal`
    const finalStep = evalAt(warmBodies, camAngleDeg, hiVal);
    bestSolved = finalStep.solved;
    bestEval = finalStep.ev;

    // Follower travel axis in world space (frameA.zAxis on followerJoint.bodyA)
    const folBasePose = poseOfBody(bestSolved.poses, followerJoint.bodyA);
    const travelAxisW = folBasePose
      ? safeUnit(toWorldDir(folBasePose, followerJoint.frameA.zAxis))
      : safeUnit(followerJoint.frameA.zAxis);
    const cosAlpha = clamp(Math.abs(dot(bestEval.contactNormal, travelAxisW)), 0, 1);
    const pressureAngleDeg = (Math.acos(cosAlpha) * 180) / Math.PI;
    if (pressureAngleDeg > maxPressureAngleDeg) maxPressureAngleDeg = pressureAngleDeg;

    let stepInterference: number | undefined;
    if (input.verifyInterferenceVolume) {
      const pCam = poseOfBody(bestSolved.poses, input.camBodyId)!;
      const pFol = poseOfBody(bestSolved.poses, input.followerBodyId)!;
      stepInterference = measureBrepInterferenceVolumeMm3(prepCam.brep, pCam, prepFol.brep, pFol);
      if (stepInterference > maxInterferenceVolumeMm3) maxInterferenceVolumeMm3 = stepInterference;
    }

    if (hiVal < minVal) minVal = hiVal;
    if (hiVal > maxVal) maxVal = hiVal;

    steps.push({
      stepIndex: i,
      camAngleDeg,
      followerValue: hiVal,
      contactPoint: bestEval.contactPoint,
      contactNormal: bestEval.contactNormal,
      pressureAngleDeg,
      signedClearanceMm: bestEval.signedClearanceMm,
      ...(stepInterference !== undefined ? { interferenceVolumeMm3: stepInterference } : {}),
      poses: bestSolved.poses,
    });

    if (bestSolved.converged) {
      const pm = new Map(bestSolved.poses.map(p => [p.id, p]));
      warmBodies = warmBodies.map(b => {
        const p = pm.get(b.id)!;
        return { ...b, position: [...p.position], rotation: [...p.rotation] };
      });
    }
  }

  return {
    ok: true,
    status: 'solved',
    steps,
    minFollowerValue: minVal,
    maxFollowerValue: maxVal,
    totalLift: maxVal - minVal,
    maxPressureAngleDeg,
    maxInterferenceVolumeMm3,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Motion Reaction Force Equilibrium & CAE Load Case Serializer
// ---------------------------------------------------------------------------

function toLocalLoadVector(pose: ContactPose, world: MotionCaeLoadVector): MotionCaeLoadVector {
  return {
    ...world,
    applicationPointMM: toLocalPoint(pose, world.applicationPointMM),
    forceN: toLocalDir(pose, world.forceN),
    ...(world.momentNMM ? { momentNMM: toLocalDir(pose, world.momentNMM) } : {}),
    ...(world.contactNormal ? { contactNormal: safeUnit(toLocalDir(pose, world.contactNormal)) } : {}),
  };
}

/**
 * Compute quasi-static/dynamic joint & contact reaction forces from a solved contact-stop or
 * cam-follower study and serialize the requested step (or peak reaction instant) into a
 * `@barocss/cad-cae` `MotionCaeLoadCase` ready for static FEA and fatigue evaluation.
 */
export function buildMotionLoadCaseFromContactStudy(
  spec: ContactStopLoadSpec | CamFollowerLoadSpec,
  options: { readonly selectionMode?: MotionLoadSelectionMode; readonly stepIndex?: number } = {},
): MotionLoadCaseBuildResult {
  const diagnostics: ContactDiagnostic[] = [];
  const selectionMode: MotionLoadSelectionMode = options.selectionMode ?? 'peak-contact';

  const fail = (diag: ContactDiagnostic): MotionLoadCaseBuildResult => ({
    ok: false,
    loadCase: null,
    reactionHistory: [],
    contactForceHistoryN: [],
    jointReactionHistoryN: [],
    diagnostics: [...diagnostics, diag],
  });

  if (!spec || typeof spec.targetBodyId !== 'string' || !spec.targetBodyId.trim()) {
    return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'targetBodyId must be a non-empty string.' });
  }
  const mu = spec.frictionCoefficient ?? 0;
  if (!isFiniteNumber(mu) || mu < 0) {
    return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'frictionCoefficient must be a finite number >= 0.' });
  }

  const reactionHistory: MotionReactionStep[] = [];

  if (spec.kind === 'contact-stop') {
    if (!isFiniteNumber(spec.actuatorLoad)) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'actuatorLoad must be a finite number.' });
    }
    if (!spec.sweep.ok || !spec.sweep.stopped || !spec.sweep.contactPair || !spec.sweep.contactPoint || !spec.sweep.contactNormal) {
      return fail({
        code: 'NO_CONTACT',
        severity: 'warning',
        message: 'Contact-stop sweep did not produce an active contact stop to serialize.',
      });
    }
    const targetPose = poseOfBody(spec.sweep.poses, spec.targetBodyId);
    if (!targetPose) {
      return fail({ code: 'UNKNOWN_BODY', severity: 'error', message: `Target body "${spec.targetBodyId}" not found in sweep poses.` });
    }
    const jointHostPose = poseOfBody(spec.sweep.poses, spec.supportJoint.bodyA) ?? targetPose;
    const jointOriginW = toWorldPoint(jointHostPose, spec.supportJoint.frameA.origin);
    const jointAxisW = safeUnit(toWorldDir(jointHostPose, spec.supportJoint.frameA.zAxis));

    const isTargetA = spec.sweep.contactPair[0] === spec.targetBodyId;
    const isTargetB = spec.sweep.contactPair[1] === spec.targetBodyId;
    if (!isTargetA && !isTargetB) {
      return fail({
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `Target body "${spec.targetBodyId}" is not part of contact pair [${spec.sweep.contactPair[0]}, ${spec.sweep.contactPair[1]}].`,
      });
    }

    // Contact normal pointing INTO targetBodyId (pushing back against penetration):
    // contactNormal points from pair[0] -> pair[1], so force on pair[0] is along -contactNormal,
    // and force on pair[1] is along +contactNormal.
    const normalIntoTarget = isTargetA ? scale(spec.sweep.contactNormal, -1) : spec.sweep.contactNormal;
    const rArm = sub(spec.sweep.contactPoint, jointOriginW);
    const isRotational = spec.supportJoint.kind === 'revolute' || spec.supportJoint.kind === 'cylindrical';

    // Tangential Coulomb friction direction opposing incipient motion at the contact point
    const loadSign = Math.sign(spec.actuatorLoad) || 1;
    const rawMotion = isRotational
      ? cross(scale(jointAxisW, loadSign), rArm)
      : scale(jointAxisW, loadSign);
    const motionDir = len(rawMotion) > 1e-12 ? safeUnit(rawMotion) : ([0, 0, 0] as Vec3);
    const tangentRaw = sub(motionDir, scale(normalIntoTarget, dot(motionDir, normalIntoTarget)));
    const tangentDir = len(tangentRaw) > 1e-9 ? scale(safeUnit(tangentRaw), -1) : ([0, 0, 0] as Vec3);
    const unitContactDir = add(normalIntoTarget, scale(tangentDir, mu));

    let normalMag = 0;
    if (isRotational) {
      const normalArm = Math.abs(dot(cross(rArm, normalIntoTarget), jointAxisW));
      const effectiveArm = Math.abs(dot(cross(rArm, unitContactDir), jointAxisW));
      if (effectiveArm <= 1e-6) {
        return fail({
          code: mu > 0 && normalArm > 1e-6 ? 'SELF_LOCKING_FRICTION' : 'DEGENERATE_GEOMETRY',
          severity: 'error',
          message: mu > 0 && normalArm > 1e-6
            ? 'Contact stop is self-locking under friction (zero net resisting moment arm).'
            : 'Contact normal passes through the rotational pivot axis (zero moment arm).',
        });
      }
      normalMag = Math.abs(spec.actuatorLoad) / effectiveArm;
    } else {
      const normalProj = Math.abs(dot(normalIntoTarget, jointAxisW));
      const effectiveProj = Math.abs(dot(unitContactDir, jointAxisW));
      if (effectiveProj <= 1e-6) {
        return fail({
          code: mu > 0 && normalProj > 1e-6 ? 'SELF_LOCKING_FRICTION' : 'DEGENERATE_GEOMETRY',
          severity: 'error',
          message: mu > 0 && normalProj > 1e-6
            ? 'Contact stop is self-locking under friction (zero net axial resistance).'
            : 'Contact normal is perpendicular to slider actuator axis.',
        });
      }
      normalMag = Math.abs(spec.actuatorLoad) / effectiveProj;
    }

    const contactForceW = scale(unitContactDir, normalMag);
    const appliedExtW: Vec3 = spec.supportJoint.kind === 'slider'
      ? scale(jointAxisW, spec.actuatorLoad)
      : [0, 0, 0];
    // Static equilibrium at support joint: F_joint + F_contact + F_ext = 0
    const jointReactionW = scale(add(contactForceW, appliedExtW), -1);
    const jointMomentW = scale(cross(rArm, contactForceW), -1);

    const worldLoads: MotionCaeLoadVector[] = [
      {
        id: 'contact_stop_reaction',
        kind: 'contact',
        label: `Contact reaction (${spec.sweep.contactPair[0]} <-> ${spec.sweep.contactPair[1]})`,
        applicationPointMM: spec.sweep.contactPoint,
        forceN: contactForceW,
        contactNormal: normalIntoTarget,
        pair: spec.sweep.contactPair,
      },
      {
        id: `joint_reaction_${spec.supportJoint.id}`,
        kind: 'joint',
        label: `Joint reaction (${spec.supportJoint.id})`,
        applicationPointMM: jointOriginW,
        forceN: jointReactionW,
        momentNMM: jointMomentW,
        jointId: spec.supportJoint.id,
      },
    ];
    if (len(appliedExtW) > 1e-9) {
      worldLoads.push({
        id: `actuator_${spec.supportJoint.id}`,
        kind: 'external',
        label: `Actuator drive (${spec.supportJoint.id})`,
        applicationPointMM: jointOriginW,
        forceN: appliedExtW,
        jointId: spec.supportJoint.id,
      });
    }

    const netForce = worldLoads.reduce<Vec3>((acc, l) => add(acc, l.forceN), [0, 0, 0]);
    const localLoads = worldLoads.map(l => toLocalLoadVector(targetPose, l));
    const stepIdx = Math.max(0, spec.sweep.steps.length - 1);

    reactionHistory.push({
      stepIndex: stepIdx,
      driverValues: { [spec.supportJoint.id]: spec.sweep.stopValue },
      contactForceMagnitudeN: len(contactForceW),
      jointReactionMagnitudeN: len(jointReactionW),
      worldLoads,
      localLoads,
      netForceImbalanceN: len(netForce),
      bodyPose: {
        positionMM: targetPose.position,
        rotationDeg: eulerOf(targetPose.matrix),
      },
    });
  } else {
    // Cam-follower quasi-static + optional inertial reaction history over all sweep steps
    if (!spec.sweep.ok || spec.sweep.steps.length === 0) {
      return fail({ code: 'NO_CONTACT', severity: 'warning', message: 'Cam-follower sweep has no solved steps.' });
    }
    if (!isFiniteNumber(spec.springPreloadN) || spec.springPreloadN < 0) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'springPreloadN must be a finite number >= 0.' });
    }
    const stiffness = spec.springStiffnessNPerMm ?? 0;
    if (!isFiniteNumber(stiffness) || stiffness < 0) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'springStiffnessNPerMm must be a finite number >= 0.' });
    }
    const massKg = spec.followerMassKg ?? 0;
    const omega = spec.camAngularSpeedRadPerS ?? 0;
    if (!isFiniteNumber(massKg) || massKg < 0 || !isFiniteNumber(omega)) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerMassKg and camAngularSpeedRadPerS must be finite.' });
    }

    const nSteps = spec.sweep.steps.length;
    const isPeriodic360 =
      nSteps >= 3
      && Math.abs(Math.abs(spec.sweep.steps[nSteps - 1].camAngleDeg - spec.sweep.steps[0].camAngleDeg) - 360) < 1e-3;
    const minLift = spec.sweep.minFollowerValue;
    const isTargetFollower = spec.targetBodyId === spec.followerBodyId;
    const isTargetCam = spec.targetBodyId === spec.camBodyId;
    if (!isTargetFollower && !isTargetCam) {
      return fail({
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `targetBodyId "${spec.targetBodyId}" must match camBodyId ("${spec.camBodyId}") or followerBodyId ("${spec.followerBodyId}").`,
      });
    }

    const secondDiffMmPerRad2 = (idx: number): number => {
      if (nSteps < 3) return 0;
      const degToRad = Math.PI / 180;
      const s = spec.sweep.steps;
      let sPrev: number;
      let sMid: number;
      let sNext: number;
      let hPrev: number;
      let hNext: number;
      if (idx > 0 && idx < nSteps - 1) {
        sPrev = s[idx - 1].followerValue;
        sMid = s[idx].followerValue;
        sNext = s[idx + 1].followerValue;
        hPrev = (s[idx].camAngleDeg - s[idx - 1].camAngleDeg) * degToRad;
        hNext = (s[idx + 1].camAngleDeg - s[idx].camAngleDeg) * degToRad;
      } else if (isPeriodic360) {
        // Periodic 360° wrap: steps[0] and steps[nSteps - 1] represent the same cam angle.
        sPrev = s[nSteps - 2].followerValue;
        sMid = s[idx].followerValue;
        sNext = s[1].followerValue;
        hPrev = (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad;
        hNext = (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad;
      } else if (idx === 0) {
        // One-sided 3-point 2nd difference at start of non-periodic sweep (no bogus wrap!)
        sPrev = s[0].followerValue;
        sMid = s[1].followerValue;
        sNext = s[2].followerValue;
        hPrev = (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad;
        hNext = (s[2].camAngleDeg - s[1].camAngleDeg) * degToRad;
      } else {
        // One-sided 3-point 2nd difference at end of non-periodic sweep
        sPrev = s[nSteps - 3].followerValue;
        sMid = s[nSteps - 2].followerValue;
        sNext = s[nSteps - 1].followerValue;
        hPrev = (s[nSteps - 2].camAngleDeg - s[nSteps - 3].camAngleDeg) * degToRad;
        hNext = (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad;
      }
      if (Math.abs(hPrev) <= 1e-9 || Math.abs(hNext) <= 1e-9 || Math.abs(hPrev + hNext) <= 1e-9) return 0;
      return (2 * ((sNext - sMid) / hNext - (sMid - sPrev) / hPrev)) / (hPrev + hNext);
    };

    for (let i = 0; i < nSteps; i++) {
      const st = spec.sweep.steps[i];
      const targetPose = poseOfBody(st.poses, spec.targetBodyId);
      const folBasePose = poseOfBody(st.poses, spec.followerJoint.bodyA);
      const camBasePose = poseOfBody(st.poses, spec.camJoint.bodyA);
      if (!targetPose || !folBasePose || !camBasePose) continue;

      const travelAxisW = safeUnit(toWorldDir(folBasePose, spec.followerJoint.frameA.zAxis));
      const camPivotW = toWorldPoint(camBasePose, spec.camJoint.frameA.origin);
      const folGuideOriginW = toWorldPoint(folBasePose, spec.followerJoint.frameA.origin);

      // Finite-difference follower acceleration d^2 s / dt^2 (m/s^2) when omega != 0 and massKg > 0
      let inertialForceN = 0;
      if (massKg > 0 && Math.abs(omega) > 1e-12 && nSteps >= 3) {
        const d2sMmPerRad2 = secondDiffMmPerRad2(i);
        const accelMPerS2 = (d2sMmPerRad2 * omega * omega) * 1e-3;
        inertialForceN = massKg * accelMPerS2;
      }

      const springForceN = spec.springPreloadN + stiffness * Math.max(0, st.followerValue - minLift);
      const axialRequiredN = Math.max(0, springForceN + inertialForceN);

      // Normal pointing from cam into follower (+contactNormal since pair is [cam, follower])
      const normalIntoFollower = dot(st.contactNormal, travelAxisW) >= 0 ? st.contactNormal : scale(st.contactNormal, -1);
      const alphaRad = (st.pressureAngleDeg * Math.PI) / 180;
      const denom = Math.cos(alphaRad) - mu * Math.sin(alphaRad);
      let normalMag: number;
      if (denom <= 1e-4) {
        diagnostics.push({
          code: 'SELF_LOCKING_FRICTION',
          severity: 'warning',
          stepIndex: st.stepIndex,
          message: `Cam-follower self-locking regime at camAngleDeg=${st.camAngleDeg.toFixed(2)} (pressure angle ${st.pressureAngleDeg.toFixed(1)} deg, mu=${mu}).`,
        });
        normalMag = axialRequiredN / 1e-4;
      } else {
        normalMag = axialRequiredN / denom;
      }

      // Tangential friction component along surface tangent opposing lift motion
      const tangentRaw = sub(travelAxisW, scale(normalIntoFollower, dot(travelAxisW, normalIntoFollower)));
      const tangentUnit = len(tangentRaw) > 1e-9 ? safeUnit(tangentRaw) : ([0, 0, 0] as Vec3);
      const contactForceOnFollowerW = add(scale(normalIntoFollower, normalMag), scale(tangentUnit, -mu * normalMag));

      let worldLoads: MotionCaeLoadVector[];
      let jointReactionMag: number;
      if (isTargetFollower) {
        // On follower: contact force from cam + spring/inertial axial force + guide side reaction = 0
        const springVecW = scale(travelAxisW, -axialRequiredN);
        const guideSideReactionW = scale(add(contactForceOnFollowerW, springVecW), -1);
        jointReactionMag = len(guideSideReactionW);
        worldLoads = [
          {
            id: `cam_contact_step_${st.stepIndex}`,
            kind: 'contact',
            label: `Cam contact on ${spec.followerBodyId}`,
            applicationPointMM: st.contactPoint,
            forceN: contactForceOnFollowerW,
            contactNormal: normalIntoFollower,
            pair: [spec.camBodyId, spec.followerBodyId],
          },
          {
            id: `guide_reaction_${spec.followerJoint.id}`,
            kind: 'joint',
            label: `Slider guide reaction (${spec.followerJoint.id})`,
            applicationPointMM: folGuideOriginW,
            forceN: guideSideReactionW,
            jointId: spec.followerJoint.id,
          },
          {
            id: `spring_preload_${spec.followerBodyId}`,
            kind: 'external',
            label: 'Follower spring & inertial load',
            applicationPointMM: targetPose.position,
            forceN: springVecW,
          },
        ];
      } else {
        // On cam: equal & opposite contact force + cam shaft bearing reaction & torque
        const contactForceOnCamW = scale(contactForceOnFollowerW, -1);
        const camShaftReactionW = scale(contactForceOnCamW, -1);
        const camShaftMomentW = scale(cross(sub(st.contactPoint, camPivotW), contactForceOnCamW), -1);
        jointReactionMag = len(camShaftReactionW);
        worldLoads = [
          {
            id: `follower_contact_step_${st.stepIndex}`,
            kind: 'contact',
            label: `Follower contact on ${spec.camBodyId}`,
            applicationPointMM: st.contactPoint,
            forceN: contactForceOnCamW,
            contactNormal: scale(normalIntoFollower, -1),
            pair: [spec.camBodyId, spec.followerBodyId],
          },
          {
            id: `cam_shaft_reaction_${spec.camJoint.id}`,
            kind: 'joint',
            label: `Cam shaft bearing reaction (${spec.camJoint.id})`,
            applicationPointMM: camPivotW,
            forceN: camShaftReactionW,
            momentNMM: camShaftMomentW,
            jointId: spec.camJoint.id,
          },
        ];
      }

      const netForce = worldLoads.reduce<Vec3>((acc, l) => add(acc, l.forceN), [0, 0, 0]);
      const localLoads = worldLoads.map(l => toLocalLoadVector(targetPose, l));
      reactionHistory.push({
        stepIndex: st.stepIndex,
        driverValues: { [spec.camJoint.id]: st.camAngleDeg, [spec.followerJoint.id]: st.followerValue },
        contactForceMagnitudeN: len(contactForceOnFollowerW),
        jointReactionMagnitudeN: jointReactionMag,
        worldLoads,
        localLoads,
        netForceImbalanceN: len(netForce),
        bodyPose: {
          positionMM: targetPose.position,
          rotationDeg: eulerOf(targetPose.matrix),
        },
      });
    }
  }

  if (reactionHistory.length === 0) {
    return fail({ code: 'NO_CONTACT', severity: 'warning', message: 'No motion reaction steps were produced.' });
  }

  let selected = reactionHistory[0];
  if (selectionMode === 'step') {
    const reqIdx = options.stepIndex ?? 0;
    const match = reactionHistory.find(r => r.stepIndex === reqIdx);
    if (!match) {
      return fail({
        code: 'NON_FINITE_INPUT',
        severity: 'error',
        message: `Requested stepIndex ${String(reqIdx)} was not found in motion reaction history.`,
      });
    }
    selected = match;
  } else if (selectionMode === 'peak-contact') {
    for (const r of reactionHistory) {
      if (r.contactForceMagnitudeN > selected.contactForceMagnitudeN) selected = r;
    }
  } else {
    for (const r of reactionHistory) {
      if (r.jointReactionMagnitudeN > selected.jointReactionMagnitudeN) selected = r;
    }
  }

  const contactForceHistoryN = reactionHistory.map(r => r.contactForceMagnitudeN);
  const jointReactionHistoryN = reactionHistory.map(r => r.jointReactionMagnitudeN);

  const loadCase: MotionCaeLoadCase = {
    schemaVersion: 1,
    targetBodyId: spec.targetBodyId,
    selectionMode,
    stepIndex: selected.stepIndex,
    driverValues: selected.driverValues,
    bodyPose: selected.bodyPose,
    worldLoads: selected.worldLoads,
    localLoads: selected.localLoads,
    peakContactForceN: Math.max(...contactForceHistoryN),
    peakJointReactionN: Math.max(...jointReactionHistoryN),
    netForceImbalanceN: selected.netForceImbalanceN,
    diagnostics: diagnostics.map(d => `${d.code}: ${d.message}`),
  };

  return {
    ok: true,
    loadCase,
    reactionHistory,
    contactForceHistoryN,
    jointReactionHistoryN,
    diagnostics,
  };
}
