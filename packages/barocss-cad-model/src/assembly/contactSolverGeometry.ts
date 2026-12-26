import { evaluateCurve, evaluateSurface, curveDomain, surfaceDomain, type Brep, type BrepFace, type Surface, type SurfaceD2Result, type TriangleBvh } from '@barocss/cad';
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

export interface LocalAabb {
  readonly min: Vec3;
  readonly max: Vec3;
}

export function aabbFromPoints(pts: readonly Vec3[], pad = 0): LocalAabb {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  if (!Number.isFinite(minX)) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  return {
    min: [minX - pad, minY - pad, minZ - pad],
    max: [maxX + pad, maxY + pad, maxZ + pad],
  };
}

/**
 * Fast zero-allocation Euclidean lower bound on the world-space separation between two local AABBs
 * transformed by rigid poses `poseA` and `poseB`. Returns `0` when the world AABBs overlap.
 */
export function worldAabbGapBound(
  bA: LocalAabb,
  poseA: ContactPose,
  bB: LocalAabb,
  poseB: ContactPose,
): number {
  const cAx = 0.5 * (bA.min[0] + bA.max[0]);
  const cAy = 0.5 * (bA.min[1] + bA.max[1]);
  const cAz = 0.5 * (bA.min[2] + bA.max[2]);
  const hAx = 0.5 * (bA.max[0] - bA.min[0]);
  const hAy = 0.5 * (bA.max[1] - bA.min[1]);
  const hAz = 0.5 * (bA.max[2] - bA.min[2]);
  const MA = poseA.matrix;
  const wAx = poseA.position[0] + MA[0] * cAx + MA[1] * cAy + MA[2] * cAz;
  const wAy = poseA.position[1] + MA[3] * cAx + MA[4] * cAy + MA[5] * cAz;
  const wAz = poseA.position[2] + MA[6] * cAx + MA[7] * cAy + MA[8] * cAz;
  const eAx = Math.abs(MA[0]) * hAx + Math.abs(MA[1]) * hAy + Math.abs(MA[2]) * hAz;
  const eAy = Math.abs(MA[3]) * hAx + Math.abs(MA[4]) * hAy + Math.abs(MA[5]) * hAz;
  const eAz = Math.abs(MA[6]) * hAx + Math.abs(MA[7]) * hAy + Math.abs(MA[8]) * hAz;

  const cBx = 0.5 * (bB.min[0] + bB.max[0]);
  const cBy = 0.5 * (bB.min[1] + bB.max[1]);
  const cBz = 0.5 * (bB.min[2] + bB.max[2]);
  const hBx = 0.5 * (bB.max[0] - bB.min[0]);
  const hBy = 0.5 * (bB.max[1] - bB.min[1]);
  const hBz = 0.5 * (bB.max[2] - bB.min[2]);
  const MB = poseB.matrix;
  const wBx = poseB.position[0] + MB[0] * cBx + MB[1] * cBy + MB[2] * cBz;
  const wBy = poseB.position[1] + MB[3] * cBx + MB[4] * cBy + MB[5] * cBz;
  const wBz = poseB.position[2] + MB[6] * cBx + MB[7] * cBy + MB[8] * cBz;
  const eBx = Math.abs(MB[0]) * hBx + Math.abs(MB[1]) * hBy + Math.abs(MB[2]) * hBz;
  const eBy = Math.abs(MB[3]) * hBx + Math.abs(MB[4]) * hBy + Math.abs(MB[5]) * hBz;
  const eBz = Math.abs(MB[6]) * hBx + Math.abs(MB[7]) * hBy + Math.abs(MB[8]) * hBz;

  const dx = Math.max(0, Math.abs(wAx - wBx) - (eAx + eBx));
  const dy = Math.max(0, Math.abs(wAy - wBy) - (eAy + eBy));
  const dz = Math.max(0, Math.abs(wAz - wBz) - (eAz + eBz));
  return Math.hypot(dx, dy, dz);
}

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
  readonly localBounds: LocalAabb;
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
  readonly localBounds: LocalAabb;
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
  readonly uPeriodic: boolean;
  readonly samples: readonly NurbsSeedSample[];
  readonly midSamples: readonly NurbsSeedSample[];
  readonly sampleStepBound: number;
  readonly linearInV: boolean;
  readonly pvConst: Vec3;
  readonly localBounds: LocalAabb;
  /** Pre-validated zero-allocation D0 evaluator writing `[x, y, z]` into `out[0..2]`. */
  readonly evalD0Into: (u: number, v: number, out: Float64Array | number[]) => void;
  /** Pre-validated zero-allocation D1 evaluator writing `[x, y, z, pux, puy, puz, pvx, pvy, pvz]` into `out[0..8]`. */
  readonly evalD1Into: (u: number, v: number, out: Float64Array | number[]) => boolean;
  /** Pre-admitted exact analytic D2 evaluator returning `{ point, du, dv, duu, duv, dvv }` (or `null` if unavailable). */
  readonly evalD2: ((u: number, v: number) => SurfaceD2Result) | null;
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
  readonly localBounds: LocalAabb;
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

const NURBS_FD_P0 = new Float64Array(3);
const NURBS_FD_PP = new Float64Array(3);
const NURBS_FD_PM = new Float64Array(3);

export function wrapOrClampNurbsU(face: PreparedNurbsFace, u: number): number {
  const [u0, u1] = face.uRange;
  if (!face.uPeriodic) return clamp(u, u0, u1);
  const span = u1 - u0;
  if (span <= 1e-12) return u0;
  if (u >= u0 && u <= u1) return u;
  let t = (u - u0) % span;
  if (t < 0) t += span;
  return clamp(u0 + t, u0, u1);
}

export function nurbsUParamDistance(face: PreparedNurbsFace, uA: number, uB: number): number {
  const d = Math.abs(uA - uB);
  if (!face.uPeriodic) return d;
  const span = face.uRange[1] - face.uRange[0];
  return d > 0.5 * span ? Math.abs(span - d) : d;
}

/**
 * Evaluate point, first partials, and signed unit outward normal of a `PreparedNurbsFace` into
 * caller-supplied `out12` (`[px, py, pz, pux, puy, puz, pvx, pvy, pvz, nx, ny, nz]`) with zero heap allocations.
 */
export function evaluatePreparedNurbsD1Into(
  face: PreparedNurbsFace,
  u: number,
  v: number,
  out12: Float64Array,
): void {
  const [u0, u1] = face.uRange;
  const [v0, v1] = face.vRange;
  const cu = wrapOrClampNurbsU(face, u);
  const cv = clamp(v, v0, v1);

  if (face.evalD1Into(cu, cv, out12)) {
    if (face.linearInV) {
      out12[6] = face.pvConst[0];
      out12[7] = face.pvConst[1];
      out12[8] = face.pvConst[2];
    }
    const pux = out12[3], puy = out12[4], puz = out12[5];
    const pvx = out12[6], pvy = out12[7], pvz = out12[8];
    const cx = puy * pvz - puz * pvy;
    const cy = puz * pvx - pux * pvz;
    const cz = pux * pvy - puy * pvx;
    const cl = Math.hypot(cx, cy, cz);
    if (cl > 1e-12) {
      const inv = face.sign / cl;
      out12[9] = cx * inv;
      out12[10] = cy * inv;
      out12[11] = cz * inv;
      return;
    }
  }

  // C0 interior crease knot or pole/apex fallback using pre-compiled `evalD0Into` (zero validateSurface overhead)
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  const hu = Math.max(1e-7, 1e-5 * uSpan);
  const hv = Math.max(1e-7, 1e-5 * vSpan);
  face.evalD0Into(cu, cv, NURBS_FD_P0);
  out12[0] = NURBS_FD_P0[0];
  out12[1] = NURBS_FD_P0[1];
  out12[2] = NURBS_FD_P0[2];

  if (cu + hu <= u1 && cu - hu >= u0) {
    face.evalD0Into(cu + hu, cv, NURBS_FD_PP);
    face.evalD0Into(cu - hu, cv, NURBS_FD_PM);
    const inv = 1 / (2 * hu);
    out12[3] = (NURBS_FD_PP[0] - NURBS_FD_PM[0]) * inv;
    out12[4] = (NURBS_FD_PP[1] - NURBS_FD_PM[1]) * inv;
    out12[5] = (NURBS_FD_PP[2] - NURBS_FD_PM[2]) * inv;
  } else if (cu + hu <= u1) {
    face.evalD0Into(cu + hu, cv, NURBS_FD_PP);
    const inv = 1 / hu;
    out12[3] = (NURBS_FD_PP[0] - out12[0]) * inv;
    out12[4] = (NURBS_FD_PP[1] - out12[1]) * inv;
    out12[5] = (NURBS_FD_PP[2] - out12[2]) * inv;
  } else {
    face.evalD0Into(cu - hu, cv, NURBS_FD_PM);
    const inv = 1 / hu;
    out12[3] = (out12[0] - NURBS_FD_PM[0]) * inv;
    out12[4] = (out12[1] - NURBS_FD_PM[1]) * inv;
    out12[5] = (out12[2] - NURBS_FD_PM[2]) * inv;
  }

  if (face.linearInV) {
    out12[6] = face.pvConst[0];
    out12[7] = face.pvConst[1];
    out12[8] = face.pvConst[2];
  } else if (cv + hv <= v1 && cv - hv >= v0) {
    face.evalD0Into(cu, cv + hv, NURBS_FD_PP);
    face.evalD0Into(cu, cv - hv, NURBS_FD_PM);
    const inv = 1 / (2 * hv);
    out12[6] = (NURBS_FD_PP[0] - NURBS_FD_PM[0]) * inv;
    out12[7] = (NURBS_FD_PP[1] - NURBS_FD_PM[1]) * inv;
    out12[8] = (NURBS_FD_PP[2] - NURBS_FD_PM[2]) * inv;
  } else if (cv + hv <= v1) {
    face.evalD0Into(cu, cv + hv, NURBS_FD_PP);
    const inv = 1 / hv;
    out12[6] = (NURBS_FD_PP[0] - out12[0]) * inv;
    out12[7] = (NURBS_FD_PP[1] - out12[1]) * inv;
    out12[8] = (NURBS_FD_PP[2] - out12[2]) * inv;
  } else {
    face.evalD0Into(cu, cv - hv, NURBS_FD_PM);
    const inv = 1 / hv;
    out12[6] = (out12[0] - NURBS_FD_PM[0]) * inv;
    out12[7] = (out12[1] - NURBS_FD_PM[1]) * inv;
    out12[8] = (out12[2] - NURBS_FD_PM[2]) * inv;
  }

  const cx = out12[4] * out12[8] - out12[5] * out12[7];
  const cy = out12[5] * out12[6] - out12[3] * out12[8];
  const cz = out12[3] * out12[7] - out12[4] * out12[6];
  const cl = Math.hypot(cx, cy, cz);
  if (cl > 1e-12) {
    const inv = face.sign / cl;
    out12[9] = cx * inv;
    out12[10] = cy * inv;
    out12[11] = cz * inv;
  } else {
    out12[9] = 0;
    out12[10] = 0;
    out12[11] = face.sign;
  }
}

export function evaluateNurbsFastWithPv(
  S: Surface,
  sign: 1 | -1,
  u: number,
  v: number,
  uRange: readonly [number, number],
  vRange: readonly [number, number],
  pvConst?: Vec3,
): { readonly p: Vec3; readonly n: Vec3; readonly pu: Vec3; readonly pv: Vec3 } {
  if (!pvConst) {
    return evaluateNurbsPointAndNormal(S, sign, u, v, uRange, vRange);
  }
  const uSpan = uRange[1] - uRange[0];
  const hu = Math.max(1e-7, 1e-5 * uSpan);
  const cu = clamp(u, uRange[0], uRange[1]);
  const cv = clamp(v, vRange[0], vRange[1]);
  const p = evaluateSurface(S, cu, cv) as Vec3;
  let pu: Vec3;
  if (cu + hu <= uRange[1]) {
    pu = scale(sub(evaluateSurface(S, cu + hu, cv) as Vec3, p), 1 / hu);
  } else {
    pu = scale(sub(p, evaluateSurface(S, cu - hu, cv) as Vec3), 1 / hu);
  }
  const n = scale(safeUnit(cross(pu, pvConst)), sign);
  return { p, n, pu, pv: pvConst };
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
  r = 1,
): { readonly vMin: number; readonly vMax: number; readonly fullCircle: boolean; readonly thetaMin: number; readonly thetaMax: number; readonly localBounds: LocalAabb } {
  const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  let hasClosedRingEdge = false;
  const pts: Vec3[] = [];
  const coedgePointLists: Vec3[][] = [];

  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (edge && edge.vertices[0] === edge.vertices[1]) {
        hasClosedRingEdge = true;
      }
      const segPts = sampleEdgeCurveLocal(brep, ce.edge, ce.sense === 'forward', 48);
      if (segPts.length > 0) {
        coedgePointLists.push(segPts);
        for (const p of segPts) pts.push(p);
      }
    }
  }

  // Fallback to untrimmed surface domain only when face carries no trim loops at all
  if (pts.length === 0 && face.surface.kind === 'surface') {
    const S = face.surface;
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
    const uRow: Vec3[] = [];
    for (let i = 0; i <= 24; i++) {
      const u = u0 + (u1 - u0) * (i / 24);
      for (let j = 0; j <= 4; j++) {
        const v = v0 + (v1 - v0) * (j / 4);
        const p = evaluateSurface(S, u, v);
        const pt: Vec3 = [p[0], p[1], p[2]];
        pts.push(pt);
        if (j === 0) uRow.push(pt);
      }
    }
    if (uRow.length > 0) coedgePointLists.push(uRow);
  }

  let vMin = Infinity;
  let vMax = -Infinity;
  for (const p of pts) {
    const d = sub(p, c);
    const v = dot(d, a);
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }

  if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) {
    vMin = 0;
    vMax = 0;
  }

  const TWO_PI = 2 * Math.PI;
  const wrapMod = (ang: number): number => {
    let t = ang % TWO_PI;
    if (t < 0) t += TWO_PI;
    return t;
  };
  const wrapSigned = (delta: number): number => {
    let d = delta % TWO_PI;
    if (d > Math.PI) d -= TWO_PI;
    if (d <= -Math.PI) d += TWO_PI;
    return d;
  };

  // Compute exact union of per-coedge angular intervals so narrow (1..15 deg) slotted collars remain partial arcs (#5258).
  const intervals: [number, number][] = [];
  let hasFullWrapCoedge = false;

  for (const segPts of coedgePointLists) {
    const segAngles: number[] = [];
    for (const p of segPts) {
      const d = sub(p, c);
      const rx = dot(d, e1);
      const ry = dot(d, e2);
      if (Math.hypot(rx, ry) > 1e-8) {
        segAngles.push(wrapMod(Math.atan2(ry, rx)));
      }
    }
    if (segAngles.length === 0) continue;
    let cur = segAngles[0];
    let uMin = cur;
    let uMax = cur;
    for (let i = 1; i < segAngles.length; i++) {
      const step = wrapSigned(segAngles[i] - segAngles[i - 1]);
      cur += step;
      if (cur < uMin) uMin = cur;
      if (cur > uMax) uMax = cur;
    }
    const span = uMax - uMin;
    if (span >= TWO_PI - 1e-3) {
      hasFullWrapCoedge = true;
      break;
    }
    const s = wrapMod(uMin);
    const e = s + span;
    if (e <= TWO_PI) {
      intervals.push([s, e]);
    } else {
      intervals.push([s, TWO_PI]);
      intervals.push([0, e - TWO_PI]);
    }
  }

  if (hasClosedRingEdge || hasFullWrapCoedge || intervals.length === 0) {
    const p0 = add(c, scale(a, vMin));
    const p1 = add(c, scale(a, vMax));
    return {
      vMin,
      vMax,
      fullCircle: true,
      thetaMin: 0,
      thetaMax: TWO_PI,
      localBounds: aabbFromPoints([p0, p1], r + 1e-3),
    };
  }

  intervals.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: [number, number][] = [];
  for (const [s, e] of intervals) {
    if (merged.length === 0 || s > merged[merged.length - 1][1] + 1e-4) {
      merged.push([s, e]);
    } else if (e > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = e;
    }
  }

  // Find largest uncovered angular gap around the circle [0, 2*PI).
  let maxGap = 0;
  let maxGapNextStart = 0;
  for (let i = 0; i < merged.length; i++) {
    const curEnd = merged[i][1];
    const nextStart = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + TWO_PI;
    const gap = Math.max(0, nextStart - curEnd);
    if (gap > maxGap) {
      maxGap = gap;
      maxGapNextStart = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0];
    }
  }

  // Only genuine seam-wrapped 360-deg cylinders (gap < 1e-3 rad ≈ 0.057 deg) are promoted to fullCircle.
  if (maxGap < 1e-3) {
    const p0 = add(c, scale(a, vMin));
    const p1 = add(c, scale(a, vMax));
    return {
      vMin,
      vMax,
      fullCircle: true,
      thetaMin: 0,
      thetaMax: TWO_PI,
      localBounds: aabbFromPoints([p0, p1], r + 1e-3),
    };
  }

  const thetaMin = wrapMod(maxGapNextStart);
  const thetaMax = thetaMin + (TWO_PI - maxGap);
  // Build tight local AABB over the partial cylindrical arc (including cardinal extrema inside [thetaMin, thetaMax])
  const arcPts: Vec3[] = [...pts];
  for (const card of [0, 0.5 * Math.PI, Math.PI, 1.5 * Math.PI]) {
    if (angleWithinSpan(card, thetaMin, thetaMax, 1e-4)) {
      const radDir = add(scale(e1, Math.cos(card)), scale(e2, Math.sin(card)));
      arcPts.push(add(add(c, scale(a, vMin)), scale(radDir, r)));
      arcPts.push(add(add(c, scale(a, vMax)), scale(radDir, r)));
    }
  }
  return {
    vMin,
    vMax,
    fullCircle: false,
    thetaMin,
    thetaMax,
    localBounds: aabbFromPoints(arcPts, 1e-3),
  };
}

export function angleWithinSpan(theta: number, thetaMin: number, thetaMax: number, tol = 1e-4): boolean {
  let t = theta;
  while (t < thetaMin - tol) t += 2 * Math.PI;
  while (t > thetaMin + 2 * Math.PI + tol) t -= 2 * Math.PI;
  return t >= thetaMin - tol && t <= thetaMax + tol;
}
