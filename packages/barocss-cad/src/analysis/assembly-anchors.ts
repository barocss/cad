// Named Part Anchors, Derived B-Rep Mate Connectors, Semantic Anchor Placement,
// Anchored Assembly Solver, and Exact Interference / Minimum Clearance Analysis (#3363, #3382).
import { BrepError, type Brep, type BrepFace } from '../brep/brep-core.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { circleOf, tessellateBrep, type BrepMesh } from '../brep/brep-tessellate.js';
import { pointTriangleDistSqScalar } from '../mesh/morton-lbvh.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { withOperationDeadline } from '../core/cancel.js';
import { surfaceD1Evaluator } from '../core/derivatives.js';
import { surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, addScaled, subScaled, dotSub, clamp, neg, midpoint3, unitCross } from '../core/vec3.js';
import type { Point } from '../types.js';
import {
  solveAssemblyMates3D,
  type AssemblyBody3D,
  type AssemblyMate3D,
  type AssemblySolveOptions3D,
  type AssemblySolveResult3D,
  type Quat4,
  type RigidPose3D,
} from '../document/assembly-mate-solver.js';
import { CadAssemblyDiagnosticCode, CadAssemblyError } from '../document/cad-assembly.js';
import { indexById, appendToMapArray, isFiniteNum } from '../core/kernel-ssot-utils.js';
import { closestPointOnTriangle } from '../mesh/triangle-bvh.js';

export type PartAnchorKind =
  | 'explicit'
  | 'face-planar'
  | 'face-cylindrical'
  | 'face-conical'
  | 'face-spherical'
  | 'face-nurbs'
  | 'bbox-face';

export type BboxAnchorSide = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'center';
export type AnchorMateOrientation = 'opposed' | 'aligned';
export type AnchorMateKind = 'rigid' | 'coincident' | 'concentric' | 'distance' | 'revolute' | 'slider';

/** Orthonormal right-handed 3D local coordinate frame attached to a part (`det([xAxis, yAxis, zAxis]) = +1`). */
export interface PartAnchor3D {
  readonly name: string;
  readonly kind: PartAnchorKind;
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly zAxis: Point;
  readonly sourceFace?: string;
  readonly radius?: number;
}

export interface DefinePartAnchorInput {
  readonly name: string;
  readonly origin: Point;
  readonly zAxis: Point;
  readonly xAxis?: Point;
  readonly kind?: PartAnchorKind;
  readonly sourceFace?: string;
  readonly radius?: number;
}

export interface DeriveFaceAnchorOptions {
  readonly flipNormal?: boolean;
  /** Axial offset along the derived `zAxis` in mm (default: 0). */
  readonly offset?: number;
  /** For cylindrical/conical faces: where along the face's axial span to place the origin (default: `'mid'`). */
  readonly axialPosition?: 'start' | 'mid' | 'end';
}

export interface AnchoredPart {
  readonly id: string;
  readonly brep: Brep;
  readonly anchors: Readonly<Record<string, PartAnchor3D>>;
}

export interface PlaceByAnchorOptions {
  /** `'opposed'` (default): mating Z axes point opposite (face-to-face touch). `'aligned'`: Z axes point same way. */
  readonly orientation?: AnchorMateOrientation;
  /** In-plane rotation around the target anchor's Z axis in degrees (default: 0). */
  readonly spinDeg?: number;
  /** Axial standoff along target anchor's Z axis in mm (default: 0). */
  readonly offset?: number;
  /** Lateral `[dx, dy]` offset in target anchor's XY plane in mm (default: `[0, 0]`). */
  readonly lateralOffset?: readonly [number, number];
}

export interface PlacedByAnchorResult {
  readonly pose: RigidPose3D;
  readonly worldAnchor: PartAnchor3D;
  readonly targetWorldAnchor: PartAnchor3D;
  readonly transformedBrep: Brep;
}

export interface AnchoredAssemblyInstanceSpec {
  readonly id: string;
  readonly partId: string;
  readonly initialPose?: Partial<RigidPose3D>;
  readonly fixed?: boolean;
}

export interface AnchoredAssemblyMateSpec {
  readonly id: string;
  readonly kind: AnchorMateKind;
  readonly instanceA: string;
  readonly anchorA: string;
  readonly instanceB: string;
  readonly anchorB: string;
  readonly orientation?: AnchorMateOrientation;
  readonly spinDeg?: number;
  readonly offset?: number;
  readonly lateralOffset?: readonly [number, number];
  /** Distance value in mm (used for `kind: 'distance'`). */
  readonly distance?: number;
}

export interface AnchoredAssemblySpec {
  readonly parts: readonly AnchoredPart[];
  readonly instances: readonly AnchoredAssemblyInstanceSpec[];
  readonly mates: readonly AnchoredAssemblyMateSpec[];
  readonly solveOptions?: AssemblySolveOptions3D;
  /** Compute pairwise interference & minimum clearance on the solved assembly (default: true). */
  readonly checkInterference?: boolean;
  readonly ignorePairs?: readonly (readonly [string, string])[];
  readonly interferenceToleranceMm?: number;
}

export interface SolvedAnchoredInstance {
  readonly id: string;
  readonly partId: string;
  readonly pose: RigidPose3D;
  readonly fixed: boolean;
  readonly brep: Brep;
  readonly worldAnchors: Readonly<Record<string, PartAnchor3D>>;
}

export interface ClearanceResult3D {
  readonly interfering: boolean;
  readonly minClearanceMm: number;
  readonly closestPointA: Point;
  readonly closestPointB: Point;
  /** Exact Boolean intersection volume (mm³) when computed during curved-surface verification (#5324). */
  readonly exactIntersectionVolumeMm3?: number;
  /** Exact Boolean intersection surface area (mm²) when computed during curved-surface verification (#5324). */
  readonly exactIntersectionAreaMm2?: number;
  /** Geometric penetration depth (mm) of the Boolean intersection solid (#5464). */
  readonly exactIntersectionDepthMm?: number;
  /** True when exact B-Rep Boolean intersection already ran for this pair. */
  readonly exactBooleanChecked?: boolean;
  /** True when bodies interfere but exact Boolean intersection volume was deferred (complexity cap or deadline budget). */
  readonly exactVolumeDeferred?: boolean;
}

export interface AssemblyInterferencePair {
  readonly idA: string;
  readonly idB: string;
  readonly interfering: boolean;
  readonly minClearanceMm: number;
  readonly closestPointA: Point;
  readonly closestPointB: Point;
  readonly exactIntersectionVolumeMm3?: number;
  readonly exactIntersectionAreaMm2?: number;
  readonly exactIntersectionDepthMm?: number;
  readonly exactBooleanChecked?: boolean;
}

export interface AssemblyInterferenceReport {
  readonly hasInterference: boolean;
  readonly interferingPairCount: number;
  readonly minClearanceMm: number;
  readonly pairs: readonly AssemblyInterferencePair[];
}

export interface SolvedAnchoredAssembly {
  readonly solve: AssemblySolveResult3D;
  readonly instances: readonly SolvedAnchoredInstance[];
  readonly interference: AssemblyInterferenceReport | null;
}

export interface ClearanceOptions {
  readonly segmentsPerQuarter?: number;
  /** Surface overlap below this threshold (mm) is treated as touching rather than interfering (default: `1e-3`). */
  readonly touchToleranceMm?: number;
  /**
   * When `false`, skips heavy 3D NURBS/B-Rep `booleanAnalytic` intersection fallback on high-face-count
   * (`> 48` combined faces) curved solid pairs once mesh/BVH and analytic-cylinder checks complete.
   * Defaults to `true` for 2-body precision queries and `computeExactVolume: true` calls.
   */
  readonly exactCurvedBoolean?: boolean;
  /** Maximum wall-clock budget (ms) per pair for exact B-Rep Boolean intersection before bounded fallback (default: `5000`). */
  readonly pairBudgetMs?: number;
  /**
   * When `true` and interference is confirmed without having already run an exact Boolean,
   * compute exact intersection volume inside `withOperationDeadline(pairBudgetMs)` (skipping
   * high-complexity curved NURBS pairs whose face-pair product exceeds 4096 so clearance never hangs).
   */
  readonly computeExactVolume?: boolean;
  /**
   * When `true`, the caller has already run an exact B-Rep Boolean intersection on `(brepA, brepB)`
   * and certified intersection volume `<= interferenceVolTol`. Skips running a duplicate `booleanAnalytic`
   * intersection while still performing analytic parallel-cylinder and fine-mesh clearance refinement.
   */
  readonly exactBooleanDisjoint?: boolean;
}

type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

const IDENTITY_QUAT: Quat4 = Object.freeze([0, 0, 0, 1]);
const BBOX_SIDE_NORMALS: Readonly<Record<BboxAnchorSide, readonly [number, number, number]>> = Object.freeze({
  top: Object.freeze([0, 0, 1] as const),
  bottom: Object.freeze([0, 0, -1] as const),
  front: Object.freeze([0, -1, 0] as const),
  back: Object.freeze([0, 1, 0] as const),
  left: Object.freeze([-1, 0, 0] as const),
  right: Object.freeze([1, 0, 0] as const),
  center: Object.freeze([0, 0, 1] as const),
});
const BBOX_SIDE_X_AXES: Readonly<Record<BboxAnchorSide, readonly [number, number, number]>> = Object.freeze({
  top: Object.freeze([1, 0, 0] as const),
  bottom: Object.freeze([1, 0, 0] as const),
  front: Object.freeze([1, 0, 0] as const),
  back: Object.freeze([-1, 0, 0] as const),
  left: Object.freeze([0, -1, 0] as const),
  right: Object.freeze([0, 1, 0] as const),
  center: Object.freeze([1, 0, 0] as const),
});

const nz = (v: number): number => (Math.abs(v) < 1e-15 ? 0 : v);
const cleanPt = (p: readonly number[]): Point => [nz(p[0]), nz(p[1]), nz(p[2])];

function assertFinitePoint(p: readonly number[], label: string): Point {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(v => isFiniteNum(v))) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `${label} must be a finite 3D point`);
  }
  return [p[0], p[1], p[2]];
}

function buildOrthonormalBasis(zRaw: Point, xHint?: Point): { xAxis: Point; yAxis: Point; zAxis: Point } {
  const zLen = len(zRaw);
  if (!(zLen > 1e-12)) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'anchor zAxis must be non-zero');
  }
  const zAxis = cleanPt(unit(zRaw));
  let xCand: Point | null = null;
  if (xHint) {
    const proj = subScaled(xHint, zAxis, dot(xHint, zAxis));
    if (len(proj) > 1e-9) xCand = cleanPt(unit(proj));
  }
  if (!xCand) {
    const fallback: Point = Math.abs(zAxis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const proj = subScaled(fallback, zAxis, dot(fallback, zAxis));
    xCand = cleanPt(unit(proj));
  }
  const yAxis = cleanPt(unitCross(zAxis, xCand));
  const xAxis = cleanPt(unitCross(yAxis, zAxis));
  return { xAxis, yAxis, zAxis };
}

/** Convert unit quaternion `[qx, qy, qz, qw]` to row-major 3×3 rotation matrix. */
export function quatToMat3(q: Quat4): Mat3 {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const x = q[0] / n;
  const y = q[1] / n;
  const z = q[2] / n;
  const w = q[3] / n;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  return [
    nz(1 - 2 * (yy + zz)), nz(2 * (xy - wz)), nz(2 * (xz + wy)),
    nz(2 * (xy + wz)), nz(1 - 2 * (xx + zz)), nz(2 * (yz - wx)),
    nz(2 * (xz - wy)), nz(2 * (yz + wx)), nz(1 - 2 * (xx + yy)),
  ];
}

/** Convert row-major 3×3 proper rotation matrix (`det = +1`) to unit quaternion `[qx, qy, qz, qw]` via Shepperd's method. */
export function mat3ToQuat(m: Mat3): Quat4 {
  const trace = m[0] + m[4] + m[8];
  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    qw = 0.25 * s;
    qx = (m[7] - m[5]) / s;
    qy = (m[2] - m[6]) / s;
    qz = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1.0 + m[0] - m[4] - m[8]) * 2;
    qw = (m[7] - m[5]) / s;
    qx = 0.25 * s;
    qy = (m[1] + m[3]) / s;
    qz = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1.0 + m[4] - m[0] - m[8]) * 2;
    qw = (m[2] - m[6]) / s;
    qx = (m[1] + m[3]) / s;
    qy = 0.25 * s;
    qz = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1.0 + m[8] - m[0] - m[4]) * 2;
    qw = (m[3] - m[1]) / s;
    qx = (m[2] + m[6]) / s;
    qy = (m[5] + m[7]) / s;
    qz = 0.25 * s;
  }
  const norm = Math.hypot(qx, qy, qz, qw) || 1;
  // Canonical positive-w hemisphere when w != 0 for deterministic outputs.
  const sign = qw < -1e-12 ? -1 : 1;
  return [nz((sign * qx) / norm), nz((sign * qy) / norm), nz((sign * qz) / norm), nz((sign * qw) / norm)];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function applyMat3(m: Mat3, v: Point): Point {
  return [
    dot(m, v),
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function frameToMat3(x: Point, y: Point, z: Point): Mat3 {
  return [
    x[0], y[0], z[0],
    x[1], y[1], z[1],
    x[2], y[2], z[2],
  ];
}

/** Transform a local `PartAnchor3D` into world coordinates using a body's `RigidPose3D`. */
export function transformPartAnchor(anchor: PartAnchor3D, pose: RigidPose3D): PartAnchor3D {
  const r = quatToMat3(pose.rotation);
  const origin = cleanPt(add(applyMat3(r, anchor.origin), pose.position));
  const xAxis = cleanPt(applyMat3(r, anchor.xAxis));
  const yAxis = cleanPt(applyMat3(r, anchor.yAxis));
  const zAxis = cleanPt(applyMat3(r, anchor.zAxis));
  return {
    ...anchor,
    origin,
    xAxis,
    yAxis,
    zAxis,
  };
}

/** Define a validated, right-handed orthonormal named 3D anchor frame on a part. */
export function definePartAnchor(input: DefinePartAnchorInput): PartAnchor3D {
  const name = input.name.trim();
  if (!name) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'anchor name must be a non-empty string');
  }
  const origin = cleanPt(assertFinitePoint(input.origin, `anchor "${name}" origin`));
  const zRaw = assertFinitePoint(input.zAxis, `anchor "${name}" zAxis`);
  const xHint = input.xAxis ? assertFinitePoint(input.xAxis, `anchor "${name}" xAxis`) : undefined;
  const { xAxis, yAxis, zAxis } = buildOrthonormalBasis(zRaw, xHint);
  return {
    name,
    kind: input.kind ?? 'explicit',
    origin,
    xAxis,
    yAxis,
    zAxis,
    ...(input.sourceFace !== undefined ? { sourceFace: input.sourceFace } : {}),
    ...(input.radius !== undefined ? { radius: input.radius } : {}),
  };
}

interface BrepFaceLookupIndex {
  readonly faceByName: Map<string, BrepFace>;
  readonly faceById: Map<string, BrepFace>;
  readonly faceByBaseName: Map<string, BrepFace>;
  readonly facesByBodyId: Map<string, Map<string, BrepFace>>;
  readonly loopsByFace: Map<string, Brep['loops'][number][]>;
  readonly coedgeById: Map<string, Brep['coedges'][number]>;
  readonly edgeById: Map<string, Brep['edges'][number]>;
}

const brepFaceIndexCache = new WeakMap<Brep, BrepFaceLookupIndex>();

function getBrepFaceIndex(brep: Brep): BrepFaceLookupIndex {
  const cached = brepFaceIndexCache.get(brep);
  if (cached) return cached;
  const faceByName = new Map<string, BrepFace>();
  const faceById = new Map<string, BrepFace>();
  const faceByBaseName = new Map<string, BrepFace>();
  const shellToBody = new Map<string, string>();
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const body = brep.bodies[bi];
    for (let si = 0; si < body.shells.length; si++) shellToBody.set(body.shells[si], body.id);
  }
  const facesByBodyId = new Map<string, Map<string, BrepFace>>();
  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    if (!faceById.has(f.id)) faceById.set(f.id, f);
    if (f.name) {
      if (!faceByName.has(f.name)) faceByName.set(f.name, f);
      const hashIdx = f.name.indexOf('#');
      const base = hashIdx > 0 ? f.name.slice(0, hashIdx) : f.name;
      if (!faceByBaseName.has(base)) faceByBaseName.set(base, f);
    }
    const bodyId = shellToBody.get(f.shell);
    if (bodyId) {
      let bMap = facesByBodyId.get(bodyId);
      if (!bMap) { bMap = new Map(); facesByBodyId.set(bodyId, bMap); }
      if (!bMap.has(f.id)) bMap.set(f.id, f);
      if (f.name) {
        if (!bMap.has(f.name)) bMap.set(f.name, f);
        const hashIdx = f.name.indexOf('#');
        const base = hashIdx > 0 ? f.name.slice(0, hashIdx) : f.name;
        if (!bMap.has(base)) bMap.set(base, f);
      }
    }
  }
  const loopsByFace = new Map<string, Brep['loops'][number][]>();
  for (let i = 0; i < brep.loops.length; i++) {
    const l = brep.loops[i];
    appendToMapArray(loopsByFace, l.face, l);
  }
  const coedgeById = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);
  const index: BrepFaceLookupIndex = { faceByName, faceById, faceByBaseName, facesByBodyId, loopsByFace, coedgeById, edgeById };
  brepFaceIndexCache.set(brep, index);
  return index;
}

function findFaceFast(brep: Brep, faceSelector: string, bodyId?: string): BrepFace | undefined {
  const idx = getBrepFaceIndex(brep);
  if (bodyId !== undefined) {
    return idx.facesByBodyId.get(bodyId)?.get(faceSelector);
  }
  return idx.faceByName.get(faceSelector) ?? idx.faceById.get(faceSelector) ?? idx.faceByBaseName.get(faceSelector);
}

function faceLoopVertices(brep: Brep, face: BrepFace): Point[] {
  const { loopsByFace, coedgeById, edgeById } = getBrepFaceIndex(brep);
  const loops = loopsByFace.get(face.id) ?? [];
  const pts: Point[] = [];
  for (const loop of loops) {
    for (const ceId of loop.coedges) {
      const ce = coedgeById.get(ceId);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (!edge) continue;
      for (const cp of edge.curve.controlPoints) pts.push(cp);
    }
  }
  return pts;
}

function longestEdgeDirection(brep: Brep, face: BrepFace, normal: Point): Point | undefined {
  const { loopsByFace, coedgeById, edgeById } = getBrepFaceIndex(brep);
  const loops = loopsByFace.get(face.id) ?? [];
  let bestDir: Point | undefined;
  let bestLen = 1e-6;
  for (const loop of loops) {
    for (const ceId of loop.coedges) {
      const ce = coedgeById.get(ceId);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (!edge || edge.curve.controlPoints.length < 2) continue;
      const a = edge.curve.controlPoints[0];
      const b = edge.curve.controlPoints[edge.curve.controlPoints.length - 1];
      const d = sub(b, a);
      const proj = subScaled(d, normal, dot(d, normal));
      const l = len(proj);
      if (l > bestLen) {
        bestLen = l;
        bestDir = unit(proj);
      }
    }
  }
  return bestDir;
}

/**
 * Derive a live **Mate Connector (`PartAnchor3D`)** directly from a named B-Rep face:
 * - Planar face: area/boundary centroid + outward unit normal (`zAxis`) + longest boundary edge (`xAxis`).
 * - Cylindrical / conical face: exact cylinder/cone axis (`zAxis`), axial start/mid/end origin, and exact `radius`.
 * - Spherical face: exact center origin and `radius`.
 * - General NURBS face: surface midpoint + oriented normal.
 */
export function deriveFaceAnchor(
  brep: Brep,
  faceSelector: string,
  anchorName?: string,
  options: DeriveFaceAnchorOptions = {},
): PartAnchor3D {
  const face = findFaceFast(brep, faceSelector);
  if (!face) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.REFERENCE,
      `cannot derive face anchor: no face matching "${faceSelector}"`,
    );
  }
  const name = anchorName?.trim() || face.name || face.id;
  const flip = options.flipNormal ? -1 : 1;
  const offset = options.offset ?? 0;
  const pts = faceLoopVertices(brep, face);
  const analytic = face.analytic;

  if (analytic?.kind === 'plane') {
    const zAxis = cleanPt(scale(unit(analytic.normal), flip));
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (pts.length > 0) {
      for (const p of pts) {
        cx += p[0];
        cy += p[1];
        cz += p[2];
      }
      const avg: Point = [cx / pts.length, cy / pts.length, cz / pts.length];
      // Project centroid cleanly onto exact plane carrier:
      const distOff = dotSub(avg, analytic.origin, analytic.normal);
      const onPlane = subScaled(avg, analytic.normal, distOff);
      const origin = cleanPt(addScaled(onPlane, zAxis, offset));
      const xHint = longestEdgeDirection(brep, face, zAxis) ?? analytic.xAxis;
      return definePartAnchor({ name, origin, zAxis, xAxis: xHint, kind: 'face-planar', sourceFace: face.name ?? face.id });
    }
    const origin = cleanPt(addScaled(analytic.origin, zAxis, offset));
    return definePartAnchor({ name, origin, zAxis, xAxis: analytic.xAxis, kind: 'face-planar', sourceFace: face.name ?? face.id });
  }

  if (analytic?.kind === 'cylinder' || analytic?.kind === 'cone') {
    const axisUnit = unit(analytic.axis);
    const zAxis = cleanPt(scale(axisUnit, flip));
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const p of pts) {
      const t = dotSub(p, analytic.origin, axisUnit);
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
    const axialPos = options.axialPosition ?? 'mid';
    const tBase = Number.isFinite(tMin) && Number.isFinite(tMax)
      ? axialPos === 'start'
        ? tMin
        : axialPos === 'end'
          ? tMax
          : 0.5 * (tMin + tMax)
      : 0;
    const baseOrigin = addScaled(analytic.origin, axisUnit, tBase);
    const origin = cleanPt(addScaled(baseOrigin, zAxis, offset));
    return definePartAnchor({
      name,
      origin,
      zAxis,
      kind: analytic.kind === 'cylinder' ? 'face-cylindrical' : 'face-conical',
      sourceFace: face.name ?? face.id,
      radius: analytic.radius,
    });
  }

  if (analytic?.kind === 'sphere') {
    const zAxis: Point = [0, 0, flip];
    const origin = cleanPt(addScaled(analytic.center, zAxis, offset));
    return definePartAnchor({
      name,
      origin,
      zAxis,
      kind: 'face-spherical',
      sourceFace: face.name ?? face.id,
      radius: analytic.radius,
    });
  }

  // #30992: Recognize exact NURBS cylindrical/planar/spherical faces without explicit `.analytic` descriptors
  // (e.g. semicircular slot end faces, split `#1`/`#2` half-cylinders, or STEP/Boolean faces).
  if (face.surface.kind !== 'facets') {
    let geom: ReturnType<typeof faceGeometry> | null = null;
    try { geom = faceGeometry(face); } catch { geom = null; }
    if (geom?.kind === 'cylinder') {
      const axisUnit = unit(geom.a);
      const zAxis = cleanPt(scale(axisUnit, flip));
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const p of pts) {
        const t = dotSub(p, geom.c, axisUnit);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
      const axialPos = options.axialPosition ?? 'mid';
      const tBase = Number.isFinite(tMin) && Number.isFinite(tMax)
        ? axialPos === 'start' ? tMin : axialPos === 'end' ? tMax : 0.5 * (tMin + tMax)
        : 0;
      const baseOrigin = addScaled(geom.c, axisUnit, tBase);
      const origin = cleanPt(addScaled(baseOrigin, zAxis, offset));
      return definePartAnchor({
        name,
        origin,
        zAxis,
        kind: 'face-cylindrical',
        sourceFace: face.name ?? face.id,
        radius: geom.r,
      });
    }
    if (geom?.kind === 'plane') {
      const zAxis = cleanPt(scale(unit(geom.n), flip));
      let cx = 0, cy = 0, cz = 0;
      if (pts.length > 0) {
        for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
        const avg: Point = [cx / pts.length, cy / pts.length, cz / pts.length];
        const distOff = dotSub(avg, geom.o, unit(geom.n));
        const onPlane = subScaled(avg, unit(geom.n), distOff);
        const origin = cleanPt(addScaled(onPlane, zAxis, offset));
        const xHint = longestEdgeDirection(brep, face, zAxis);
        return definePartAnchor({ name, origin, zAxis, xAxis: xHint, kind: 'face-planar', sourceFace: face.name ?? face.id });
      }
      const origin = cleanPt(addScaled(geom.o, zAxis, offset));
      return definePartAnchor({ name, origin, zAxis, kind: 'face-planar', sourceFace: face.name ?? face.id });
    }
    const dom = surfaceDomain(face.surface);
    const uMid = 0.5 * (dom.u[0] + dom.u[1]);
    const vMid = 0.5 * (dom.v[0] + dom.v[1]);
    const evalPos = surfaceEvaluator(face.surface);
    const evalD1 = surfaceD1Evaluator(face.surface);
    const pMid = evalPos(uMid, vMid);
    const d1 = evalD1(uMid, vMid);
    const rawN = cross(d1.du, d1.dv);
    const senseSign = face.sense === 'reversed' ? -1 : 1;
    const zAxis = len(rawN) > 1e-12 ? cleanPt(scale(unit(rawN), senseSign * flip)) : ([0, 0, flip] as Point);
    const origin = cleanPt(addScaled(pMid, zAxis, offset));
    return definePartAnchor({
      name,
      origin,
      zAxis,
      xAxis: len(d1.du) > 1e-12 ? unit(d1.du) : undefined,
      kind: 'face-nurbs',
      sourceFace: face.name ?? face.id,
    });
  }

  throw new CadAssemblyError(
    CadAssemblyDiagnosticCode.REPRESENTABILITY,
    `cannot derive anchor from faceted face "${faceSelector}" without analytic descriptor`,
  );
}

/** Derive a semantic bounding-box face anchor (`top`, `bottom`, `front`, `back`, `left`, `right`, `center`) on a B-Rep. */
export function deriveBboxAnchor(brep: Brep, side: BboxAnchorSide, anchorName?: string): PartAnchor3D {
  const { min, max } = brepEnclosingBounds(brep);
  const cx = 0.5 * (min[0] + max[0]);
  const cy = 0.5 * (min[1] + max[1]);
  const cz = 0.5 * (min[2] + max[2]);
  const origin: Point =
    side === 'top'
      ? [cx, cy, max[2]]
      : side === 'bottom'
        ? [cx, cy, min[2]]
        : side === 'front'
          ? [cx, min[1], cz]
          : side === 'back'
            ? [cx, max[1], cz]
            : side === 'left'
              ? [min[0], cy, cz]
              : side === 'right'
                ? [max[0], cy, cz]
                : [cx, cy, cz];
  const n = BBOX_SIDE_NORMALS[side];
  const x = BBOX_SIDE_X_AXES[side];
  return definePartAnchor({
    name: anchorName?.trim() || side,
    origin,
    zAxis: [n[0], n[1], n[2]],
    xAxis: [x[0], x[1], x[2]],
    kind: 'bbox-face',
  });
}

/** Bundle a B-Rep solid with a dictionary of named 3D anchors (explicit, face-derived, or bbox-derived). */
export function createAnchoredPart(
  id: string,
  brep: Brep,
  anchors: readonly PartAnchor3D[] = [],
): AnchoredPart {
  const trimmedId = id.trim();
  if (!trimmedId) {
    throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'anchored part id must be non-empty');
  }
  const map: Record<string, PartAnchor3D> = {};
  for (const anchor of anchors) {
    if (Object.hasOwn(map, anchor.name)) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.IDENTITY,
        `duplicate anchor name "${anchor.name}" on part "${trimmedId}"`,
      );
    }
    map[anchor.name] = Object.freeze({ ...anchor });
  }
  return Object.freeze({ id: trimmedId, brep, anchors: Object.freeze(map) });
}

function getAnchorOrThrow(part: AnchoredPart, anchorName: string): PartAnchor3D {
  const found = part.anchors[anchorName];
  if (!found) {
    const avail = Object.keys(part.anchors).join(', ') || '(none)';
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.REFERENCE,
      `part "${part.id}" has no anchor named "${anchorName}" (available: ${avail})`,
    );
  }
  return found;
}

/** Compute exact relative rigid transform `(relativePosition, relativeRotation)` placing `anchorB` onto `anchorA`. */
function relativePoseBetweenAnchors(
  anchorA: PartAnchor3D,
  anchorB: PartAnchor3D,
  options: PlaceByAnchorOptions = {},
): RigidPose3D {
  const orientation: AnchorMateOrientation = options.orientation ?? 'opposed';
  const spinRad = ((options.spinDeg ?? 0) * Math.PI) / 180;
  const offset = options.offset ?? 0;
  const [dx, dy] = options.lateralOffset ?? [0, 0];

  const c = Math.cos(spinRad);
  const s = Math.sin(spinRad);
  const xDesired = cleanPt(addScaled(scale(anchorA.xAxis, c), anchorA.yAxis, s));
  const zDesired = orientation === 'opposed' ? cleanPt(neg(anchorA.zAxis)) : anchorA.zAxis;
  const yDesired = cleanPt(unitCross(zDesired, xDesired));
  const rDesired = frameToMat3(xDesired, yDesired, zDesired);
  const rLocalB = frameToMat3(anchorB.xAxis, anchorB.yAxis, anchorB.zAxis);
  const rRel = mulMat3(rDesired, transposeMat3(rLocalB));
  const rotation = mat3ToQuat(rRel);

  const targetOrigin = add(
    addScaled(anchorA.origin, anchorA.zAxis, offset),
    addScaled(scale(anchorA.xAxis, dx), anchorA.yAxis, dy),
  );
  const position = cleanPt(sub(targetOrigin, applyMat3(rRel, anchorB.origin)));
  return { position, rotation };
}

/**
 * Exact closed-form SE(3) rigid placement snapping `movingPart[movingAnchorName]` onto
 * `targetPart[targetAnchorName]` at `targetPose` (zero solver iterations, `< 1e-13 mm` exact).
 */
export function placeByAnchor(
  movingPart: AnchoredPart,
  movingAnchorName: string,
  targetPose: Partial<RigidPose3D>,
  targetPart: AnchoredPart,
  targetAnchorName: string,
  options: PlaceByAnchorOptions = {},
): PlacedByAnchorResult {
  const movingLocal = getAnchorOrThrow(movingPart, movingAnchorName);
  const targetLocal = getAnchorOrThrow(targetPart, targetAnchorName);
  const fullTargetPose: RigidPose3D = {
    position: targetPose.position ?? [0, 0, 0],
    rotation: targetPose.rotation ?? IDENTITY_QUAT,
  };
  const targetWorld = transformPartAnchor(targetLocal, fullTargetPose);
  const pose = relativePoseBetweenAnchors(targetWorld, movingLocal, options);
  const worldAnchor = transformPartAnchor(movingLocal, pose);
  const transformedBrep = transformBrep(movingPart.brep, {
    matrix: quatToMat3(pose.rotation),
    offset: pose.position,
  });
  return {
    pose,
    worldAnchor,
    targetWorldAnchor: targetWorld,
    transformedBrep,
  };
}

/** Convert a semantic anchor-to-anchor mate spec into a canonical `AssemblyMate3D` equation for `solveAssemblyMates3D`. */
export function mateFromAnchors(
  spec: AnchoredAssemblyMateSpec,
  partA: AnchoredPart,
  partB: AnchoredPart,
): AssemblyMate3D {
  const a = getAnchorOrThrow(partA, spec.anchorA);
  const b = getAnchorOrThrow(partB, spec.anchorB);
  const solverOrient: 'aligned' | 'anti-aligned' =
    (spec.orientation ?? 'opposed') === 'aligned' ? 'aligned' : 'anti-aligned';

  switch (spec.kind) {
    case 'rigid': {
      const rel = relativePoseBetweenAnchors(a, b, {
        orientation: spec.orientation ?? 'opposed',
        spinDeg: spec.spinDeg,
        offset: spec.offset,
        lateralOffset: spec.lateralOffset,
      });
      return {
        id: spec.id,
        kind: 'fixed-transform',
        bodyA: spec.instanceA,
        bodyB: spec.instanceB,
        relativePosition: rel.position,
        relativeRotation: rel.rotation,
      };
    }
    case 'coincident':
      return {
        id: spec.id,
        kind: 'coincident-plane',
        bodyA: spec.instanceA,
        pointA: a.origin,
        normalA: a.zAxis,
        bodyB: spec.instanceB,
        pointB: b.origin,
        normalB: b.zAxis,
        orientation: solverOrient,
        ...(spec.offset !== undefined ? { offset: spec.offset } : {}),
      };
    case 'concentric':
      return {
        id: spec.id,
        kind: 'concentric',
        bodyA: spec.instanceA,
        originA: a.origin,
        axisA: a.zAxis,
        bodyB: spec.instanceB,
        originB: b.origin,
        axisB: b.zAxis,
        orientation: spec.orientation ? solverOrient : 'any',
      };
    case 'distance':
      return {
        id: spec.id,
        kind: 'distance',
        bodyA: spec.instanceA,
        pointA: a.origin,
        bodyB: spec.instanceB,
        pointB: b.origin,
        value: spec.distance ?? spec.offset ?? 0,
      };
    case 'revolute':
      return {
        id: spec.id,
        kind: 'revolute',
        bodyA: spec.instanceA,
        originA: a.origin,
        axisA: a.zAxis,
        bodyB: spec.instanceB,
        originB: b.origin,
        axisB: b.zAxis,
        orientation: solverOrient,
      };
    case 'slider':
      return {
        id: spec.id,
        kind: 'prismatic',
        bodyA: spec.instanceA,
        originA: a.origin,
        axisA: a.zAxis,
        refA: a.xAxis,
        bodyB: spec.instanceB,
        originB: b.origin,
        axisB: b.zAxis,
        refB: b.xAxis,
        orientation: solverOrient,
      };
  }
}

// ---- Exact Triangle-Triangle Minimum Distance & Solid Interference Engine ----

interface TriAabb {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

interface AnalyticCylinderFace {
  readonly faceId: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly isInner: boolean;
  readonly sagitta: number;
  readonly triStart: number;
  readonly triEnd: number;
}

interface FlatMeshBvh {
  readonly nodeCount: number;
  readonly minX: Float64Array;
  readonly minY: Float64Array;
  readonly minZ: Float64Array;
  readonly maxX: Float64Array;
  readonly maxY: Float64Array;
  readonly maxZ: Float64Array;
  /** For leaf (`count[n] > 0`): start offset in `triOrder`. For internal (`count[n] === 0`): left child index. */
  readonly leftOrStart: Int32Array;
  /** For leaf (`count[n] > 0`): number of triangles. For internal (`count[n] === 0`): negative right child index (`-rightIdx`). */
  readonly countOrNegRight: Int32Array;
  readonly triOrder: Int32Array;
}

interface PreparedMesh {
  readonly brep: Brep;
  readonly segs: number;
  readonly mesh: BrepMesh;
  readonly triCount: number;
  readonly triBounds: readonly TriAabb[];
  readonly triSagitta: Float64Array;
  readonly bvh: FlatMeshBvh;
  readonly bounds: TriAabb;
  readonly maxCurvedSagittaMm: number;
  readonly cylinders: readonly AnalyticCylinderFace[];
  readonly nonCylTriIndices: readonly number[];
  exactBounds?: { readonly min: Point; readonly max: Point };
  shellBounds?: readonly TriAabb[];
}

function exactBoundsOf(prep: PreparedMesh): { readonly min: Point; readonly max: Point } {
  if (!prep.exactBounds) prep.exactBounds = brepEnclosingBounds(prep.brep);
  return prep.exactBounds;
}

function shellBoundsOf(prep: PreparedMesh): readonly TriAabb[] {
  if (prep.shellBounds) return prep.shellBounds;
  const shells = prep.brep.shells;
  if (shells.length <= 1) {
    prep.shellBounds = [prep.bounds];
    return prep.shellBounds;
  }
  const faceRangeById = new Map<string, { triStart: number; triEnd: number }>();
  for (let fi = 0; fi < prep.mesh.faces.length; fi++) {
    const mf = prep.mesh.faces[fi];
    const triStart = Math.floor(mf.indexOffset / 3);
    faceRangeById.set(mf.faceId, { triStart, triEnd: triStart + Math.floor(mf.indexCount / 3) });
  }
  const out: TriAabb[] = [];
  for (let si = 0; si < shells.length; si++) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const faceId of shells[si].faces) {
      const range = faceRangeById.get(faceId);
      if (!range) continue;
      for (let t = range.triStart; t < range.triEnd && t < prep.triCount; t++) {
        const tb = prep.triBounds[t];
        if (tb.minX < minX) minX = tb.minX;
        if (tb.minY < minY) minY = tb.minY;
        if (tb.minZ < minZ) minZ = tb.minZ;
        if (tb.maxX > maxX) maxX = tb.maxX;
        if (tb.maxY > maxY) maxY = tb.maxY;
        if (tb.maxZ > maxZ) maxZ = tb.maxZ;
      }
    }
    if (Number.isFinite(minX)) out.push({ minX, minY, minZ, maxX, maxY, maxZ });
  }
  prep.shellBounds = out.length > 0 ? out : [prep.bounds];
  return prep.shellBounds;
}

let _aaDualStackA = new Int32Array(256);
let _aaDualStackB = new Int32Array(256);
let _aaDualBusy = false;

function dualBvhMinDistance(
  prepA: PreparedMesh,
  prepB: PreparedMesh,
  touchTol: number,
  aabbOverlap: boolean,
  initBestSq: number,
  initBestA: Point,
  initBestB: Point,
  ignoreCrossing = false,
  skipTriPair?: (ta: number, tb: number) => boolean,
  acceptCandidate?: (ta: number, tb: number, ptA: Point, ptB: Point) => boolean,
): { bestSq: number; bestA: Point; bestB: Point; strictCrossing: boolean; crossingPairSagitta: number } {
  const PA = prepA.mesh.positions;
  const IA = prepA.mesh.indices;
  const PB = prepB.mesh.positions;
  const IB = prepB.mesh.indices;
  const bvhA = prepA.bvh;
  const bvhB = prepB.bvh;
  const boundsA = prepA.triBounds;
  const boundsB = prepB.triBounds;
  const planeTol = Math.max(touchTol, 1e-5);
  const planeTolSq = planeTol * planeTol;
  const crossTol = 1e-4;
  let bestSq = initBestSq;
  let bestA: Point = initBestA;
  let bestB: Point = initBestB;
  let strictCrossing = false;
  let crossingPairSagitta = Infinity;
  if (bvhA.nodeCount > 0 && bvhB.nodeCount > 0) {
    const borrowed = !_aaDualBusy;
    _aaDualBusy = true;
    let stackA = borrowed ? _aaDualStackA : new Int32Array(256);
    let stackB = borrowed ? _aaDualStackB : new Int32Array(256);
    try {
      let sp = 0;
      stackA[sp] = 0;
      stackB[sp] = 0;
      sp++;
      while (sp > 0 && !strictCrossing) {
        sp--;
        const nA = stackA[sp];
        const nB = stackB[sp];
        const nodeD2 = bvhNodeDistSq(bvhA, nA, bvhB, nB);
        if (nodeD2 > bestSq && !(aabbOverlap && nodeD2 <= 1e-12)) continue;
        if (!aabbOverlap && nodeD2 >= bestSq) continue;

        const cntA = bvhA.countOrNegRight[nA];
        const cntB = bvhB.countOrNegRight[nB];
        if (cntA > 0 && cntB > 0) {
          const startA = bvhA.leftOrStart[nA];
          const startB = bvhB.leftOrStart[nB];
          const endA = startA + cntA;
          const endB = startB + cntB;
          for (let ka = startA; ka < endA && !strictCrossing; ka++) {
            const ta = bvhA.triOrder[ka];
            const ba = boundsA[ta];
            const baMinX = ba.minX, baMinY = ba.minY, baMinZ = ba.minZ;
            const baMaxX = ba.maxX, baMaxY = ba.maxY, baMaxZ = ba.maxZ;
            const t3a = 3 * ta;
            const ia0 = IA[t3a] * 3, ia1 = IA[t3a + 1] * 3, ia2 = IA[t3a + 2] * 3;
            const a0x = PA[ia0], a0y = PA[ia0 + 1], a0z = PA[ia0 + 2];
            const a1x = PA[ia1], a1y = PA[ia1 + 1], a1z = PA[ia1 + 2];
            const a2x = PA[ia2], a2y = PA[ia2 + 1], a2z = PA[ia2 + 2];
            const ae1x = a1x - a0x, ae1y = a1y - a0y, ae1z = a1z - a0z;
            const ae2x = a2x - a0x, ae2y = a2y - a0y, ae2z = a2z - a0z;
            const anx = ae1y * ae2z - ae1z * ae2y;
            const any = ae1z * ae2x - ae1x * ae2z;
            const anz = ae1x * ae2y - ae1y * ae2x;
            const anLenSq = anx * anx + any * any + anz * anz;
            const sagA = prepA.triSagitta[ta];

            for (let kb = startB; kb < endB; kb++) {
              const tb = bvhB.triOrder[kb];
              if (skipTriPair && skipTriPair(ta, tb)) continue;
              const bb = boundsB[tb];
              const dxB = baMinX > bb.maxX ? baMinX - bb.maxX : (bb.minX > baMaxX ? bb.minX - baMaxX : 0);
              const dyB = baMinY > bb.maxY ? baMinY - bb.maxY : (bb.minY > baMaxY ? bb.minY - baMaxY : 0);
              const dzB = baMinZ > bb.maxZ ? baMinZ - bb.maxZ : (bb.minZ > baMaxZ ? bb.minZ - baMaxZ : 0);
              const boxD2 = dxB * dxB + dyB * dyB + dzB * dzB;
              if (boxD2 >= bestSq && !(aabbOverlap && boxD2 <= 1e-12)) continue;

              const t3b = 3 * tb;
              const ib0 = IB[t3b] * 3, ib1 = IB[t3b + 1] * 3, ib2 = IB[t3b + 2] * 3;
              const b0x = PB[ib0], b0y = PB[ib0 + 1], b0z = PB[ib0 + 2];
              const b1x = PB[ib1], b1y = PB[ib1 + 1], b1z = PB[ib1 + 2];
              const b2x = PB[ib2], b2y = PB[ib2 + 1], b2z = PB[ib2 + 2];
              const be1x = b1x - b0x, be1y = b1y - b0y, be1z = b1z - b0z;
              const be2x = b2x - b0x, be2y = b2y - b0y, be2z = b2z - b0z;
              const bnx = be1y * be2z - be1z * be2y;
              const bny = be1z * be2x - be1x * be2z;
              const bnz = be1x * be2y - be1y * be2x;
              const bnLenSq = bnx * bnx + bny * bny + bnz * bnz;

              if (
                !ignoreCrossing && (
                  segCrossesTriInteriorScalar(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
                  segCrossesTriInteriorScalar(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
                  segCrossesTriInteriorScalar(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
                  segCrossesTriInteriorScalar(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol) ||
                  segCrossesTriInteriorScalar(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol) ||
                  segCrossesTriInteriorScalar(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol)
                )
              ) {
                strictCrossing = true;
                crossingPairSagitta = sagA + prepB.triSagitta[tb];
                bestSq = 0;
                const hit: Point = [_tpdHitX, _tpdHitY, _tpdHitZ];
                bestA = hit;
                bestB = hit;
                break;
              }

              const pairBest = trianglePairDistSqScalar(
                a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z,
                b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z,
              );
              if (pairBest < bestSq) {
                const candA: Point = [_tpdAX, _tpdAY, _tpdAZ];
                const candB: Point = [_tpdBX, _tpdBY, _tpdBZ];
                if (!acceptCandidate || acceptCandidate(ta, tb, candA, candB)) {
                  bestSq = pairBest;
                  bestA = candA;
                  bestB = candB;
                }
              }
            }
          }
        } else {
          if (sp + 2 > stackA.length) {
            const cap = stackA.length * 2;
            const nSA = new Int32Array(cap);
            const nSB = new Int32Array(cap);
            nSA.set(stackA);
            nSB.set(stackB);
            stackA = nSA;
            stackB = nSB;
            if (borrowed) {
              _aaDualStackA = nSA;
              _aaDualStackB = nSB;
            }
          }
          if (cntB > 0 || (cntA === 0 && (bvhA.maxX[nA] - bvhA.minX[nA] + bvhA.maxY[nA] - bvhA.minY[nA] + bvhA.maxZ[nA] - bvhA.minZ[nA]) >= (bvhB.maxX[nB] - bvhB.minX[nB] + bvhB.maxY[nB] - bvhB.minY[nB] + bvhB.maxZ[nB] - bvhB.minZ[nB]))) {
            const leftA = bvhA.leftOrStart[nA];
            const rightA = -cntA;
            const dL = bvhNodeDistSq(bvhA, leftA, bvhB, nB);
            const dR = bvhNodeDistSq(bvhA, rightA, bvhB, nB);
            if (dL <= dR) {
              if (dR <= bestSq || (aabbOverlap && dR <= 1e-12)) { stackA[sp] = rightA; stackB[sp] = nB; sp++; }
              if (dL <= bestSq || (aabbOverlap && dL <= 1e-12)) { stackA[sp] = leftA; stackB[sp] = nB; sp++; }
            } else {
              if (dL <= bestSq || (aabbOverlap && dL <= 1e-12)) { stackA[sp] = leftA; stackB[sp] = nB; sp++; }
              if (dR <= bestSq || (aabbOverlap && dR <= 1e-12)) { stackA[sp] = rightA; stackB[sp] = nB; sp++; }
            }
          } else {
            const leftB = bvhB.leftOrStart[nB];
            const rightB = -cntB;
            const dL = bvhNodeDistSq(bvhA, nA, bvhB, leftB);
            const dR = bvhNodeDistSq(bvhA, nA, bvhB, rightB);
            if (dL <= dR) {
              if (dR <= bestSq || (aabbOverlap && dR <= 1e-12)) { stackA[sp] = nA; stackB[sp] = rightB; sp++; }
              if (dL <= bestSq || (aabbOverlap && dL <= 1e-12)) { stackA[sp] = nA; stackB[sp] = leftB; sp++; }
            } else {
              if (dL <= bestSq || (aabbOverlap && dL <= 1e-12)) { stackA[sp] = nA; stackB[sp] = leftB; sp++; }
              if (dR <= bestSq || (aabbOverlap && dR <= 1e-12)) { stackA[sp] = nA; stackB[sp] = rightB; sp++; }
            }
          }
        }
      }
    } finally {
      if (borrowed) _aaDualBusy = false;
    }
  }
  return { bestSq, bestA, bestB, strictCrossing, crossingPairSagitta };
}

function probeTriangleInwardWitness(
  prep: PreparedMesh,
  ov: TriAabb,
  touchTol: number,
  probe: (pt: Point) => boolean,
): boolean {
  const bvh = prep.bvh;
  if (bvh.nodeCount === 0) return false;
  const minDim = Math.min(ov.maxX - ov.minX, ov.maxY - ov.minY, ov.maxZ - ov.minZ);
  const eps = Math.min(minDim * 0.4, Math.max(touchTol * 2, 1e-3));
  if (!(eps > touchTol)) return false;
  const P = prep.mesh.positions;
  const I = prep.mesh.indices;
  const stack = [0];
  let checked = 0;
  while (stack.length > 0 && checked < 64) {
    const n = stack.pop()!;
    if (
      bvh.maxX[n] < ov.minX || bvh.minX[n] > ov.maxX ||
      bvh.maxY[n] < ov.minY || bvh.minY[n] > ov.maxY ||
      bvh.maxZ[n] < ov.minZ || bvh.minZ[n] > ov.maxZ
    ) continue;
    const cnt = bvh.countOrNegRight[n];
    if (cnt > 0) {
      const start = bvh.leftOrStart[n];
      for (let k = start; k < start + cnt && checked < 64; k++) {
        const t = bvh.triOrder[k];
        const tb = prep.triBounds[t];
        if (
          tb.maxX < ov.minX || tb.minX > ov.maxX ||
          tb.maxY < ov.minY || tb.minY > ov.maxY ||
          tb.maxZ < ov.minZ || tb.minZ > ov.maxZ
        ) continue;
        const i0 = I[3 * t] * 3, i1 = I[3 * t + 1] * 3, i2 = I[3 * t + 2] * 3;
        const a0: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
        const a1: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
        const a2: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
        const cx = (a0[0] + a1[0] + a2[0]) / 3;
        const cy = (a0[1] + a1[1] + a2[1]) / 3;
        const cz = (a0[2] + a1[2] + a2[2]) / 3;
        if (
          cx < ov.minX - touchTol || cx > ov.maxX + touchTol ||
          cy < ov.minY - touchTol || cy > ov.maxY + touchTol ||
          cz < ov.minZ - touchTol || cz > ov.maxZ + touchTol
        ) continue;
        const nVec = cross(sub(a1, a0), sub(a2, a0));
        const nLen = len(nVec);
        if (!(nLen > 1e-12)) continue;
        const inv = 1 / nLen;
        const ux = nVec[0] * inv, uy = nVec[1] * inv, uz = nVec[2] * inv;
        checked++;
        if (probe([cx - ux * eps, cy - uy * eps, cz - uz * eps])) return true;
        if (probe([cx + ux * eps, cy + uy * eps, cz + uz * eps])) return true;
      }
    } else {
      stack.push(bvh.leftOrStart[n], -cnt);
    }
  }
  return false;
}

function extractAnalyticCurvedInfo(
  brep: Brep,
  mesh: BrepMesh,
  triCount: number,
  segmentsPerQuarter: number,
): { maxCurvedSagittaMm: number; triSagitta: Float64Array; cylinders: AnalyticCylinderFace[]; nonCylTriIndices: number[] } {
  const halfStep = Math.PI / (4 * Math.max(1, segmentsPerQuarter));
  const sagFactor = 1 - Math.cos(halfStep);
  let maxCurvedSagittaMm = 0;
  const triSagitta = new Float64Array(triCount);
  const cylinders: AnalyticCylinderFace[] = [];
  const cylFaceIds = new Set<string>();

  const meshFaceRanges = new Map<string, { readonly triStart: number; readonly triEnd: number }>();
  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const mf = mesh.faces[fi];
    const triStart = Math.floor(mf.indexOffset / 3);
    meshFaceRanges.set(mf.faceId, { triStart, triEnd: triStart + Math.floor(mf.indexCount / 3) });
  }

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    if (face.surface.kind !== 'surface') continue;
    const geom = faceGeometry(face);
    if (geom.kind === 'plane') continue;
    if (geom.kind === 'cylinder') {
      const r = geom.r;
      const sag = r * sagFactor;
      if (sag > maxCurvedSagittaMm) maxCurvedSagittaMm = sag;
      const axis = unit(geom.a);
      const origin = geom.c;
      const isInner = geom.out < 0;
      let zMin = Infinity;
      let zMax = -Infinity;
      for (const row of face.surface.controlPoints) {
        for (const cp of row) {
          const z = dotSub(cp, origin, axis);
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
        }
      }
      if (Number.isFinite(zMin) && Number.isFinite(zMax)) {
        const range = meshFaceRanges.get(face.id);
        cylinders.push({
          faceId: face.id,
          origin,
          axis,
          radius: r,
          zMin,
          zMax,
          isInner,
          sagitta: sag,
          triStart: range?.triStart ?? 0,
          triEnd: range?.triEnd ?? 0,
        });
        cylFaceIds.add(face.id);
      }
    } else if (face.analytic?.kind === 'sphere') {
      const sag = face.analytic.radius * sagFactor;
      if (sag > maxCurvedSagittaMm) maxCurvedSagittaMm = sag;
    } else if (face.analytic?.kind === 'torus') {
      const sag = (face.analytic.majorRadius + face.analytic.minorRadius) * sagFactor;
      if (sag > maxCurvedSagittaMm) maxCurvedSagittaMm = sag;
    } else {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const row of face.surface.controlPoints) {
        for (const cp of row) {
          if (cp[0] < minX) minX = cp[0]; if (cp[0] > maxX) maxX = cp[0];
          if (cp[1] < minY) minY = cp[1]; if (cp[1] > maxY) maxY = cp[1];
          if (cp[2] < minZ) minZ = cp[2]; if (cp[2] > maxZ) maxZ = cp[2];
        }
      }
      // Note: planar faceted meshes (e.g. SubD control cages or flat bilinear quads) were already skipped via `geom.kind === 'plane'`.
      // For genuinely curved freeform NURBS patches, bound local patch chord sagitta by control-net span rather than global body size.
      const rows = face.surface.controlPoints.length;
      const cols = rows > 0 ? face.surface.controlPoints[0].length : 0;
      const spanScale = Math.max(1, Math.max(rows - 1, cols - 1));
      const patchSpan = (0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)) / spanScale;
      const sag = patchSpan * sagFactor;
      if (Number.isFinite(sag) && sag > maxCurvedSagittaMm) maxCurvedSagittaMm = sag;
      const range = meshFaceRanges.get(face.id);
      if (range && Number.isFinite(sag) && sag > 0) {
        for (let t = range.triStart; t < range.triEnd && t < triCount; t++) triSagitta[t] = sag;
      }
      continue;
    }
    const fRange = meshFaceRanges.get(face.id);
    if (fRange) {
      const faceSag =
        geom.kind === 'cylinder'
          ? geom.r * sagFactor
          : face.analytic?.kind === 'sphere'
            ? face.analytic.radius * sagFactor
            : face.analytic?.kind === 'torus'
              ? (face.analytic.majorRadius + face.analytic.minorRadius) * sagFactor
              : 0;
      if (faceSag > 0) {
        for (let t = fRange.triStart; t < fRange.triEnd && t < triCount; t++) triSagitta[t] = faceSag;
      }
    }
  }

  const nonCylTriIndices: number[] = [];
  if (cylFaceIds.size > 0) {
    for (let fi = 0; fi < mesh.faces.length; fi++) {
      const mf = mesh.faces[fi];
      if (cylFaceIds.has(mf.faceId)) continue;
      const triStart = Math.floor(mf.indexOffset / 3);
      const triEnd = triStart + Math.floor(mf.indexCount / 3);
      for (let t = triStart; t < triEnd; t++) nonCylTriIndices.push(t);
    }
  }
  return { maxCurvedSagittaMm, triSagitta, cylinders, nonCylTriIndices };
}

function buildFlatMeshBvh(triBounds: readonly TriAabb[], leafMax = 8): FlatMeshBvh {
  const n = triBounds.length;
  const maxNodes = Math.max(1, 2 * n);
  const minX = new Float64Array(maxNodes);
  const minY = new Float64Array(maxNodes);
  const minZ = new Float64Array(maxNodes);
  const maxX = new Float64Array(maxNodes);
  const maxY = new Float64Array(maxNodes);
  const maxZ = new Float64Array(maxNodes);
  const leftOrStart = new Int32Array(maxNodes);
  const countOrNegRight = new Int32Array(maxNodes);
  const triOrder = new Int32Array(n);
  const cx = new Float64Array(n);
  const cy = new Float64Array(n);
  const cz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    triOrder[i] = i;
    const b = triBounds[i];
    cx[i] = 0.5 * (b.minX + b.maxX);
    cy[i] = 0.5 * (b.minY + b.maxY);
    cz[i] = 0.5 * (b.minZ + b.maxZ);
  }
  if (n === 0) {
    return { nodeCount: 0, minX, minY, minZ, maxX, maxY, maxZ, leftOrStart, countOrNegRight, triOrder };
  }
  let nodeCount = 1;
  const pendingNode = [0];
  const pendingStart = [0];
  const pendingEnd = [n];
  while (pendingNode.length > 0) {
    const idx = pendingNode.pop()!;
    const start = pendingStart.pop()!;
    const end = pendingEnd.pop()!;
    let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
    let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const tb = triBounds[triOrder[k]];
      if (tb.minX < bMinX) bMinX = tb.minX;
      if (tb.minY < bMinY) bMinY = tb.minY;
      if (tb.minZ < bMinZ) bMinZ = tb.minZ;
      if (tb.maxX > bMaxX) bMaxX = tb.maxX;
      if (tb.maxY > bMaxY) bMaxY = tb.maxY;
      if (tb.maxZ > bMaxZ) bMaxZ = tb.maxZ;
    }
    minX[idx] = bMinX; minY[idx] = bMinY; minZ[idx] = bMinZ;
    maxX[idx] = bMaxX; maxY[idx] = bMaxY; maxZ[idx] = bMaxZ;
    const count = end - start;
    if (count <= leafMax) {
      leftOrStart[idx] = start;
      countOrNegRight[idx] = count;
      continue;
    }
    const ex = bMaxX - bMinX, ey = bMaxY - bMinY, ez = bMaxZ - bMinZ;
    const centroids = ex >= ey && ex >= ez ? cx : ey >= ez ? cy : cz;
    let cSum = 0;
    for (let k = start; k < end; k++) cSum += centroids[triOrder[k]];
    const splitVal = cSum / count;
    let i = start;
    let j = end - 1;
    while (i <= j) {
      while (i <= j && centroids[triOrder[i]] < splitVal) i++;
      while (i <= j && centroids[triOrder[j]] >= splitVal) j--;
      if (i < j) {
        const tmp = triOrder[i];
        triOrder[i] = triOrder[j];
        triOrder[j] = tmp;
        i++;
        j--;
      }
    }
    const mid = i <= start || i >= end ? (start + (count >> 1)) : i;
    const leftIdx = nodeCount++;
    const rightIdx = nodeCount++;
    leftOrStart[idx] = leftIdx;
    countOrNegRight[idx] = -rightIdx;
    pendingNode.push(rightIdx, leftIdx);
    pendingStart.push(mid, start);
    pendingEnd.push(end, mid);
  }
  return {
    nodeCount,
    minX: minX.subarray(0, nodeCount),
    minY: minY.subarray(0, nodeCount),
    minZ: minZ.subarray(0, nodeCount),
    maxX: maxX.subarray(0, nodeCount),
    maxY: maxY.subarray(0, nodeCount),
    maxZ: maxZ.subarray(0, nodeCount),
    leftOrStart: leftOrStart.subarray(0, nodeCount),
    countOrNegRight: countOrNegRight.subarray(0, nodeCount),
    triOrder,
  };
}

const preparedClearanceMeshCache = /* @__PURE__ */ new WeakMap<Brep, Map<number, PreparedMesh>>();

function prepareClearanceMesh(brep: Brep, segmentsPerQuarter: number): PreparedMesh {
  let bySegs = preparedClearanceMeshCache.get(brep);
  const cached = bySegs?.get(segmentsPerQuarter);
  if (cached) return cached;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  const P = mesh.positions;
  const I = mesh.indices;
  const triCount = Math.floor(I.length / 3);
  const triBounds: TriAabb[] = new Array<TriAabb>(triCount);
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMinZ = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;
  let gMaxZ = -Infinity;
  for (let t = 0; t < triCount; t++) {
    const i0 = I[3 * t] * 3;
    const i1 = I[3 * t + 1] * 3;
    const i2 = I[3 * t + 2] * 3;
    const minX = Math.min(P[i0], P[i1], P[i2]);
    const minY = Math.min(P[i0 + 1], P[i1 + 1], P[i2 + 1]);
    const minZ = Math.min(P[i0 + 2], P[i1 + 2], P[i2 + 2]);
    const maxX = Math.max(P[i0], P[i1], P[i2]);
    const maxY = Math.max(P[i0 + 1], P[i1 + 1], P[i2 + 1]);
    const maxZ = Math.max(P[i0 + 2], P[i1 + 2], P[i2 + 2]);
    triBounds[t] = { minX, minY, minZ, maxX, maxY, maxZ };
    if (minX < gMinX) gMinX = minX;
    if (minY < gMinY) gMinY = minY;
    if (minZ < gMinZ) gMinZ = minZ;
    if (maxX > gMaxX) gMaxX = maxX;
    if (maxY > gMaxY) gMaxY = maxY;
    if (maxZ > gMaxZ) gMaxZ = maxZ;
  }
  const { maxCurvedSagittaMm, triSagitta, cylinders, nonCylTriIndices } = extractAnalyticCurvedInfo(
    brep,
    mesh,
    triCount,
    segmentsPerQuarter,
  );
  const bvh = buildFlatMeshBvh(triBounds);
  const prepared: PreparedMesh = {
    brep,
    segs: segmentsPerQuarter,
    mesh,
    triCount,
    triBounds,
    triSagitta,
    bvh,
    bounds: { minX: gMinX, minY: gMinY, minZ: gMinZ, maxX: gMaxX, maxY: gMaxY, maxZ: gMaxZ },
    maxCurvedSagittaMm,
    cylinders,
    nonCylTriIndices,
  };
  if (!bySegs) {
    bySegs = new Map<number, PreparedMesh>();
    preparedClearanceMeshCache.set(brep, bySegs);
  }
  bySegs.set(segmentsPerQuarter, prepared);
  return prepared;
}

function aabbDistSq(a: TriAabb, b: TriAabb): number {
  const dx = a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0;
  const dy = a.maxY < b.minY ? b.minY - a.maxY : b.maxY < a.minY ? a.minY - b.maxY : 0;
  const dz = a.maxZ < b.minZ ? b.minZ - a.maxZ : b.maxZ < a.minZ ? a.minZ - b.maxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

function distSqPt(a: Point, b: Point): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

/** Exact closest point on triangle (a, b, c) to point p (Ericson, Real-Time Collision Detection §5.1.5). */


/** Exact closest points between two 3D line segments (p1-q1) and (p2-q2) (Ericson §5.1.9). */
function closestPointsOnSegments(p1: Point, q1: Point, p2: Point, q2: Point): readonly [Point, Point, number] {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const EPS = 1e-14;
  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    return [p1, p2, distSqPt(p1, p2)];
  }
  if (a <= EPS) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= EPS) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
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
  const c1 = addScaled(p1, d1, s);
  const c2 = addScaled(p2, d2, t);
  return [c1, c2, distSqPt(c1, c2)];
}

/** Exact segment vs triangle interior intersection (Möller-Trumbore) for detecting solid penetration. */
function segmentIntersectsTriangle(
  p0: Point,
  p1: Point,
  a: Point,
  b: Point,
  c: Point,
  tol: number,
  touchTol = 0,
): Point | null {
  const dir = sub(p1, p0);
  const e1 = sub(b, a);
  const e2 = sub(c, a);
  const triN = cross(e1, e2);
  const triNLen = len(triN);
  const dirLen = len(dir);
  if (!(triNLen > 1e-14) || !(dirLen > 1e-14)) return null;
  const pvec = cross(dir, e2);
  const det = dot(e1, pvec);
  // Dimensionless scale-invariant coplanarity / parallel filter (#4440).
  if (Math.abs(det) <= 1e-7 * dirLen * triNLen) return null;
  // Require endpoints to strictly straddle the triangle plane beyond touchTol (ignoring flush touches, #4440).
  const planeTol = Math.max(touchTol, 1e-5);
  const invN = 1 / triNLen;
  const s0 = dotSub(p0, a, triN) * invN;
  const s1 = dotSub(p1, a, triN) * invN;
  if (!((s0 > planeTol && s1 < -planeTol) || (s0 < -planeTol && s1 > planeTol))) return null;
  const invDet = 1 / det;
  const tvec = sub(p0, a);
  const u = dot(tvec, pvec) * invDet;
  if (u < tol || u > 1 - tol) return null;
  const qvec = cross(tvec, e1);
  const v = dot(dir, qvec) * invDet;
  if (v < tol || u + v > 1 - tol) return null;
  const t = dot(e2, qvec) * invDet;
  if (t < tol || t > 1 - tol) return null;
  return addScaled(p0, dir, t);
}

let _tpdHitX = 0, _tpdHitY = 0, _tpdHitZ = 0;
let _tpdAX = 0, _tpdAY = 0, _tpdAZ = 0;
let _tpdBX = 0, _tpdBY = 0, _tpdBZ = 0;
let _ptcX = 0, _ptcY = 0, _ptcZ = 0;
let _sscAX = 0, _sscAY = 0, _sscAZ = 0;
let _sscBX = 0, _sscBY = 0, _sscBZ = 0;

function pointTriClosestScalar(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    _ptcX = ax; _ptcY = ay; _ptcZ = az;
    return apx * apx + apy * apy + apz * apz;
  }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    _ptcX = bx; _ptcY = by; _ptcZ = bz;
    return bpx * bpx + bpy * bpy + bpz * bpz;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const denom = d1 - d3;
    const v = denom !== 0 ? d1 / denom : 0;
    _ptcX = ax + v * abx; _ptcY = ay + v * aby; _ptcZ = az + v * abz;
    const dx = px - _ptcX, dy = py - _ptcY, dz = pz - _ptcZ;
    return dx * dx + dy * dy + dz * dz;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    _ptcX = cx; _ptcY = cy; _ptcZ = cz;
    return cpx * cpx + cpy * cpy + cpz * cpz;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const denom = d2 - d6;
    const w = denom !== 0 ? d2 / denom : 0;
    _ptcX = ax + w * acx; _ptcY = ay + w * acy; _ptcZ = az + w * acz;
    const dx = px - _ptcX, dy = py - _ptcY, dz = pz - _ptcZ;
    return dx * dx + dy * dy + dz * dz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const num = d4 - d3;
    const denom = num + (d5 - d6);
    const w = denom !== 0 ? num / denom : 0;
    _ptcX = bx + w * (cx - bx); _ptcY = by + w * (cy - by); _ptcZ = bz + w * (cz - bz);
    const dx = px - _ptcX, dy = py - _ptcY, dz = pz - _ptcZ;
    return dx * dx + dy * dy + dz * dz;
  }
  const sum = va + vb + vc;
  if (sum === 0 || !Number.isFinite(sum)) {
    _ptcX = ax; _ptcY = ay; _ptcZ = az;
    return apx * apx + apy * apy + apz * apz;
  }
  const inv = 1 / sum;
  const v = vb * inv, w = vc * inv;
  _ptcX = ax + abx * v + acx * w;
  _ptcY = ay + aby * v + acy * w;
  _ptcZ = az + abz * v + acz * w;
  const dx = px - _ptcX, dy = py - _ptcY, dz = pz - _ptcZ;
  return dx * dx + dy * dy + dz * dz;
}

function segSegClosestScalar(
  p1x: number, p1y: number, p1z: number, q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number, q2x: number, q2y: number, q2z: number,
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (a <= 1e-24 && e <= 1e-24) {
    _sscAX = p1x; _sscAY = p1y; _sscAZ = p1z;
    _sscBX = p2x; _sscBY = p2y; _sscBZ = p2z;
    return rx * rx + ry * ry + rz * rz;
  }
  if (a <= 1e-24) {
    t = f / e;
    if (t < 0) t = 0; else if (t > 1) t = 1;
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-24) {
      s = -c / a;
      if (s < 0) s = 0; else if (s > 1) s = 1;
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > 1e-24) {
        s = (b * f - c * e) / denom;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = -c / a;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      } else if (t > 1) {
        t = 1;
        s = (b - c) / a;
        if (s < 0) s = 0; else if (s > 1) s = 1;
      }
    }
  }
  _sscAX = p1x + d1x * s; _sscAY = p1y + d1y * s; _sscAZ = p1z + d1z * s;
  _sscBX = p2x + d2x * t; _sscBY = p2y + d2y * t; _sscBZ = p2z + d2z * t;
  const dx = _sscAX - _sscBX, dy = _sscAY - _sscBY, dz = _sscAZ - _sscBZ;
  return dx * dx + dy * dy + dz * dz;
}

function segCrossesTriInteriorScalar(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  ax: number, ay: number, az: number,
  e1x: number, e1y: number, e1z: number,
  e2x: number, e2y: number, e2z: number,
  nx: number, ny: number, nz: number,
  nLenSq: number,
  planeTolSq: number,
  tol: number,
): boolean {
  if (!(nLenSq > 1e-28)) return false;
  const raw0 = (p0x - ax) * nx + (p0y - ay) * ny + (p0z - az) * nz;
  const raw1 = (p1x - ax) * nx + (p1y - ay) * ny + (p1z - az) * nz;
  if (raw0 * raw1 >= 0) return false;
  const tolSqN = planeTolSq * nLenSq;
  if (raw0 * raw0 <= tolSqN || raw1 * raw1 <= tolSqN) return false;
  const dirX = p1x - p0x, dirY = p1y - p0y, dirZ = p1z - p0z;
  const dirLenSq = dirX * dirX + dirY * dirY + dirZ * dirZ;
  if (!(dirLenSq > 1e-28)) return false;
  const pvecX = dirY * e2z - dirZ * e2y;
  const pvecY = dirZ * e2x - dirX * e2z;
  const pvecZ = dirX * e2y - dirY * e2x;
  const det = e1x * pvecX + e1y * pvecY + e1z * pvecZ;
  if (det * det <= 1e-14 * dirLenSq * nLenSq) return false;
  const invDet = 1 / det;
  const tx = p0x - ax, ty = p0y - ay, tz = p0z - az;
  const u = (tx * pvecX + ty * pvecY + tz * pvecZ) * invDet;
  if (u < tol || u > 1 - tol) return false;
  const qvecX = ty * e1z - tz * e1y;
  const qvecY = tz * e1x - tx * e1z;
  const qvecZ = tx * e1y - ty * e1x;
  const v = (dirX * qvecX + dirY * qvecY + dirZ * qvecZ) * invDet;
  if (v < tol || u + v > 1 - tol) return false;
  const t = (e2x * qvecX + e2y * qvecY + e2z * qvecZ) * invDet;
  if (t < tol || t > 1 - tol) return false;
  _tpdHitX = p0x + dirX * t;
  _tpdHitY = p0y + dirY * t;
  _tpdHitZ = p0z + dirZ * t;
  return true;
}

function trianglePairDistSqScalar(
  a0x: number, a0y: number, a0z: number,
  a1x: number, a1y: number, a1z: number,
  a2x: number, a2y: number, a2z: number,
  b0x: number, b0y: number, b0z: number,
  b1x: number, b1y: number, b1z: number,
  b2x: number, b2y: number, b2z: number,
): number {
  let best = pointTriClosestScalar(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  let wAx = a0x, wAy = a0y, wAz = a0z, wBx = _ptcX, wBy = _ptcY, wBz = _ptcZ;

  let d2 = pointTriClosestScalar(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d2 < best) { best = d2; wAx = a1x; wAy = a1y; wAz = a1z; wBx = _ptcX; wBy = _ptcY; wBz = _ptcZ; }
  d2 = pointTriClosestScalar(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d2 < best) { best = d2; wAx = a2x; wAy = a2y; wAz = a2z; wBx = _ptcX; wBy = _ptcY; wBz = _ptcZ; }

  d2 = pointTriClosestScalar(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d2 < best) { best = d2; wAx = _ptcX; wAy = _ptcY; wAz = _ptcZ; wBx = b0x; wBy = b0y; wBz = b0z; }
  d2 = pointTriClosestScalar(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d2 < best) { best = d2; wAx = _ptcX; wAy = _ptcY; wAz = _ptcZ; wBx = b1x; wBy = b1y; wBz = b1z; }
  d2 = pointTriClosestScalar(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d2 < best) { best = d2; wAx = _ptcX; wAy = _ptcY; wAz = _ptcZ; wBx = b2x; wBy = b2y; wBz = b2z; }

  d2 = segSegClosestScalar(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a0x, a0y, a0z, a1x, a1y, a1z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a0x, a0y, a0z, a1x, a1y, a1z, b2x, b2y, b2z, b0x, b0y, b0z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }

  d2 = segSegClosestScalar(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a1x, a1y, a1z, a2x, a2y, a2z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a1x, a1y, a1z, a2x, a2y, a2z, b2x, b2y, b2z, b0x, b0y, b0z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }

  d2 = segSegClosestScalar(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a2x, a2y, a2z, a0x, a0y, a0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }
  d2 = segSegClosestScalar(a2x, a2y, a2z, a0x, a0y, a0z, b2x, b2y, b2z, b0x, b0y, b0z);
  if (d2 < best) { best = d2; wAx = _sscAX; wAy = _sscAY; wAz = _sscAZ; wBx = _sscBX; wBy = _sscBY; wBz = _sscBZ; }

  _tpdAX = wAx; _tpdAY = wAy; _tpdAZ = wAz;
  _tpdBX = wBx; _tpdBY = wBy; _tpdBZ = wBz;
  return best;
}

function trianglePairDistance(
  a0: Point,
  a1: Point,
  a2: Point,
  b0: Point,
  b1: Point,
  b2: Point,
  touchTol = 0,
): { readonly distSq: number; readonly ptA: Point; readonly ptB: Point; readonly strictCrossing: boolean } {
  const a0x = a0[0], a0y = a0[1], a0z = a0[2];
  const a1x = a1[0], a1y = a1[1], a1z = a1[2];
  const a2x = a2[0], a2y = a2[1], a2z = a2[2];
  const b0x = b0[0], b0y = b0[1], b0z = b0[2];
  const b1x = b1[0], b1y = b1[1], b1z = b1[2];
  const b2x = b2[0], b2y = b2[1], b2z = b2[2];
  const ae1x = a1x - a0x, ae1y = a1y - a0y, ae1z = a1z - a0z;
  const ae2x = a2x - a0x, ae2y = a2y - a0y, ae2z = a2z - a0z;
  const anx = ae1y * ae2z - ae1z * ae2y, any = ae1z * ae2x - ae1x * ae2z, anz = ae1x * ae2y - ae1y * ae2x;
  const anLenSq = anx * anx + any * any + anz * anz;
  const be1x = b1x - b0x, be1y = b1y - b0y, be1z = b1z - b0z;
  const be2x = b2x - b0x, be2y = b2y - b0y, be2z = b2z - b0z;
  const bnx = be1y * be2z - be1z * be2y, bny = be1z * be2x - be1x * be2z, bnz = be1x * be2y - be1y * be2x;
  const bnLenSq = bnx * bnx + bny * bny + bnz * bnz;
  const planeTol = Math.max(touchTol, 1e-5);
  const planeTolSq = planeTol * planeTol;
  const crossTol = 1e-4;
  if (
    segCrossesTriInteriorScalar(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
    segCrossesTriInteriorScalar(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
    segCrossesTriInteriorScalar(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, be1x, be1y, be1z, be2x, be2y, be2z, bnx, bny, bnz, bnLenSq, planeTolSq, crossTol) ||
    segCrossesTriInteriorScalar(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol) ||
    segCrossesTriInteriorScalar(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol) ||
    segCrossesTriInteriorScalar(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, ae1x, ae1y, ae1z, ae2x, ae2y, ae2z, anx, any, anz, anLenSq, planeTolSq, crossTol)
  ) {
    const hit: Point = [_tpdHitX, _tpdHitY, _tpdHitZ];
    return { distSq: 0, ptA: hit, ptB: hit, strictCrossing: true };
  }
  const distSq = trianglePairDistSqScalar(
    a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z,
    b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z,
  );
  return { distSq, ptA: [_tpdAX, _tpdAY, _tpdAZ], ptB: [_tpdBX, _tpdBY, _tpdBZ], strictCrossing: false };
}

function hasTriangleWithinMarginBvh(pt: Point, prep: PreparedMesh, marginMm: number): boolean {
  const bvh = prep.bvh;
  if (bvh.nodeCount === 0) return false;
  const px = pt[0], py = pt[1], pz = pt[2];
  const marginSq = marginMm * marginMm;
  const P = prep.mesh.positions;
  const I = prep.mesh.indices;
  const stack = [0];
  while (stack.length > 0) {
    const n = stack.pop()!;
    const dx = px < bvh.minX[n] ? bvh.minX[n] - px : px > bvh.maxX[n] ? px - bvh.maxX[n] : 0;
    const dy = py < bvh.minY[n] ? bvh.minY[n] - py : py > bvh.maxY[n] ? py - bvh.maxY[n] : 0;
    const dz = pz < bvh.minZ[n] ? bvh.minZ[n] - pz : pz > bvh.maxZ[n] ? pz - bvh.maxZ[n] : 0;
    if (dx * dx + dy * dy + dz * dz > marginSq) continue;
    const cnt = bvh.countOrNegRight[n];
    if (cnt > 0) {
      const start = bvh.leftOrStart[n];
      for (let k = start; k < start + cnt; k++) {
        const t = bvh.triOrder[k];
        const tb = prep.triBounds[t];
        if (
          px < tb.minX - marginMm || px > tb.maxX + marginMm ||
          py < tb.minY - marginMm || py > tb.maxY + marginMm ||
          pz < tb.minZ - marginMm || pz > tb.maxZ + marginMm
        ) continue;
        const i0 = I[3 * t] * 3, i1 = I[3 * t + 1] * 3, i2 = I[3 * t + 2] * 3;
        if (pointTriangleDistSqScalar(
          px, py, pz,
          P[i0], P[i0 + 1], P[i0 + 2],
          P[i1], P[i1 + 1], P[i1 + 2],
          P[i2], P[i2 + 1], P[i2 + 2],
        ) <= marginSq) return true;
      }
    } else {
      stack.push(bvh.leftOrStart[n], -cnt);
    }
  }
  return false;
}

const RAY_DIRS_3: readonly Point[] = Object.freeze([
  unit([1, 0.3141592653589793, 0.2718281828459045]),
  unit([0.2718281828459045, 1, -0.3141592653589793]),
  unit([-0.3141592653589793, 0.2718281828459045, 1]),
]);

function countRayCrossingsBvh(pt: Point, dir: Point, prep: PreparedMesh): number {
  const bvh = prep.bvh;
  if (bvh.nodeCount === 0) return 0;
  const ox = pt[0], oy = pt[1], oz = pt[2];
  const invX = 1 / dir[0], invY = 1 / dir[1], invZ = 1 / dir[2];
  const P = prep.mesh.positions;
  const I = prep.mesh.indices;
  let hits = 0;
  const stack = [0];
  while (stack.length > 0) {
    const n = stack.pop()!;
    const tx1 = (bvh.minX[n] - ox) * invX, tx2 = (bvh.maxX[n] - ox) * invX;
    let tmin = Math.min(tx1, tx2), tmax = Math.max(tx1, tx2);
    const ty1 = (bvh.minY[n] - oy) * invY, ty2 = (bvh.maxY[n] - oy) * invY;
    tmin = clamp(ty2, tmin, ty1);
    tmax = Math.min(tmax, Math.max(ty1, ty2));
    const tz1 = (bvh.minZ[n] - oz) * invZ, tz2 = (bvh.maxZ[n] - oz) * invZ;
    tmin = clamp(tz2, tmin, tz1);
    tmax = Math.min(tmax, Math.max(tz1, tz2));
    if (tmax < Math.max(0, tmin)) continue;
    const cnt = bvh.countOrNegRight[n];
    if (cnt > 0) {
      const start = bvh.leftOrStart[n];
      for (let k = start; k < start + cnt; k++) {
        const t = bvh.triOrder[k];
        const i0 = I[3 * t] * 3, i1 = I[3 * t + 1] * 3, i2 = I[3 * t + 2] * 3;
        const v0x = P[i0], v0y = P[i0 + 1], v0z = P[i0 + 2];
        const e1x = P[i1] - v0x, e1y = P[i1 + 1] - v0y, e1z = P[i1 + 2] - v0z;
        const e2x = P[i2] - v0x, e2y = P[i2 + 1] - v0y, e2z = P[i2 + 2] - v0z;
        const hx = dir[1] * e2z - dir[2] * e2y;
        const hy = dir[2] * e2x - dir[0] * e2z;
        const hz = dir[0] * e2y - dir[1] * e2x;
        const a = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(a) < 1e-12) continue;
        const f = 1 / a;
        const sx = ox - v0x, sy = oy - v0y, sz = oz - v0z;
        const u = f * (sx * hx + sy * hy + sz * hz);
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = f * (dir[0] * qx + dir[1] * qy + dir[2] * qz);
        if (v < 0 || u + v > 1) continue;
        const rayT = f * (e2x * qx + e2y * qy + e2z * qz);
        if (rayT > 1e-9) hits++;
      }
    } else {
      stack.push(bvh.leftOrStart[n], -cnt);
    }
  }
  return hits;
}

/** Exact Van Oosterom–Strackee solid-angle generalized winding number test (with O(log T) BVH acceleration on >256-tri meshes). */
function isPointStrictlyInsideMesh(pt: Point, prep: PreparedMesh, marginMm: number): boolean {
  if (prep.triCount > 256) {
    const b = prep.bounds;
    if (
      pt[0] <= b.minX + marginMm || pt[0] >= b.maxX - marginMm ||
      pt[1] <= b.minY + marginMm || pt[1] >= b.maxY - marginMm ||
      pt[2] <= b.minZ + marginMm || pt[2] >= b.maxZ - marginMm
    ) {
      return false;
    }
    if (hasTriangleWithinMarginBvh(pt, prep, marginMm)) return false;
    const p0 = countRayCrossingsBvh(pt, RAY_DIRS_3[0], prep) & 1;
    const p1 = countRayCrossingsBvh(pt, RAY_DIRS_3[1], prep) & 1;
    if (p0 === p1) return p0 === 1;
    return (countRayCrossingsBvh(pt, RAY_DIRS_3[2], prep) & 1) === 1;
  }
  const b = prep.bounds;
  if (
    pt[0] <= b.minX + marginMm || pt[0] >= b.maxX - marginMm ||
    pt[1] <= b.minY + marginMm || pt[1] >= b.maxY - marginMm ||
    pt[2] <= b.minZ + marginMm || pt[2] >= b.maxZ - marginMm
  ) {
    return false;
  }
  const P = prep.mesh.positions;
  const I = prep.mesh.indices;
  const marginSq = marginMm * marginMm;
  const px = pt[0], py = pt[1], pz = pt[2];
  let totalSolidAngle = 0;
  for (let t = 0; t < prep.triCount; t++) {
    const i0 = I[3 * t] * 3;
    const i1 = I[3 * t + 1] * 3;
    const i2 = I[3 * t + 2] * 3;
    const ax = P[i0] - px, ay = P[i0 + 1] - py, az = P[i0 + 2] - pz;
    const bx = P[i1] - px, by = P[i1 + 1] - py, bz = P[i1 + 2] - pz;
    const cx = P[i2] - px, cy = P[i2 + 1] - py, cz = P[i2 + 2] - pz;
    const la = Math.hypot(ax, ay, az);
    const lb = Math.hypot(bx, by, bz);
    const lc = Math.hypot(cx, cy, cz);
    if (la <= marginMm || lb <= marginMm || lc <= marginMm) return false;
    // Quick triangle-AABB proximity check before closest-point guard against boundary points within marginMm.
    const tb = prep.triBounds[t];
    if (
      px >= tb.minX - marginMm && px <= tb.maxX + marginMm &&
      py >= tb.minY - marginMm && py <= tb.maxY + marginMm &&
      pz >= tb.minZ - marginMm && pz <= tb.maxZ + marginMm
    ) {
      const q = closestPointOnTriangle(pt, [P[i0], P[i0 + 1], P[i0 + 2]], [P[i1], P[i1 + 1], P[i1 + 2]], [P[i2], P[i2 + 1], P[i2 + 2]]);
      if (distSqPt(pt, q) <= marginSq) return false;
    }
    const det =
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
    const denom =
      la * lb * lc +
      (ax * bx + ay * by + az * bz) * lc +
      (bx * cx + by * cy + bz * cz) * la +
      (cx * ax + cy * ay + cz * az) * lb;
    totalSolidAngle += 2 * Math.atan2(det, denom);
  }
  return Math.abs(totalSolidAngle) > 2 * Math.PI;
}

function seedUpperBoundClearance(
  PA: ArrayLike<number>,
  PB: ArrayLike<number>,
  boundsA: TriAabb,
  boundsB: TriAabb,
): { readonly bestSq: number; readonly bestA: Point; readonly bestB: Point } {
  const nVertA = Math.floor(PA.length / 3);
  const nVertB = Math.floor(PB.length / 3);
  if (nVertA === 0 || nVertB === 0) {
    return { bestSq: Infinity, bestA: [0, 0, 0], bestB: [0, 0, 0] };
  }
  const strideA = Math.max(1, Math.floor(nVertA / 64));
  const strideB = Math.max(1, Math.floor(nVertB / 64));
  const cBx = 0.5 * (boundsB.minX + boundsB.maxX);
  const cBy = 0.5 * (boundsB.minY + boundsB.maxY);
  const cBz = 0.5 * (boundsB.minZ + boundsB.maxZ);
  let nearAIdx = 0;
  let nearAD2 = Infinity;
  for (let i = 0; i < nVertA; i += strideA) {
    const o = i * 3;
    const dx = PA[o] - cBx;
    const dy = PA[o + 1] - cBy;
    const dz = PA[o + 2] - cBz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < nearAD2) {
      nearAD2 = d2;
      nearAIdx = o;
    }
  }
  const seedAx = PA[nearAIdx];
  const seedAy = PA[nearAIdx + 1];
  const seedAz = PA[nearAIdx + 2];

  let nearBIdx = 0;
  let bestSq = Infinity;
  for (let j = 0; j < nVertB; j += strideB) {
    const o = j * 3;
    const dx = PB[o] - seedAx;
    const dy = PB[o + 1] - seedAy;
    const dz = PB[o + 2] - seedAz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestSq) {
      bestSq = d2;
      nearBIdx = o;
    }
  }
  const bestB: Point = [PB[nearBIdx], PB[nearBIdx + 1], PB[nearBIdx + 2]];

  let refinedAIdx = nearAIdx;
  for (let i = 0; i < nVertA; i += strideA) {
    const o = i * 3;
    const dx = PA[o] - bestB[0];
    const dy = PA[o + 1] - bestB[1];
    const dz = PA[o + 2] - bestB[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestSq) {
      bestSq = d2;
      refinedAIdx = o;
    }
  }
  const bestA: Point = [PA[refinedAIdx], PA[refinedAIdx + 1], PA[refinedAIdx + 2]];
  return { bestSq, bestA, bestB };
}

function bvhNodeDistSq(bvhA: FlatMeshBvh, nA: number, bvhB: FlatMeshBvh, nB: number): number {
  const dx = bvhA.maxX[nA] < bvhB.minX[nB] ? bvhB.minX[nB] - bvhA.maxX[nA] : bvhB.maxX[nB] < bvhA.minX[nA] ? bvhA.minX[nA] - bvhB.maxX[nB] : 0;
  const dy = bvhA.maxY[nA] < bvhB.minY[nB] ? bvhB.minY[nB] - bvhA.maxY[nA] : bvhB.maxY[nB] < bvhA.minY[nA] ? bvhA.minY[nA] - bvhB.maxY[nB] : 0;
  const dz = bvhA.maxZ[nA] < bvhB.minZ[nB] ? bvhB.minZ[nB] - bvhA.maxZ[nA] : bvhB.maxZ[nB] < bvhA.minZ[nA] ? bvhA.minZ[nA] - bvhB.maxZ[nB] : 0;
  return dx * dx + dy * dy + dz * dz;
}

function hasDeepInteriorWitnessBeyondSagitta(
  prepA: PreparedMesh,
  prepB: PreparedMesh,
  crossPt: Point,
  touchTol: number,
): boolean {
  const marginA = prepA.maxCurvedSagittaMm + touchTol;
  const marginB = prepB.maxCurvedSagittaMm + touchTol;
  const a = prepA.bounds, b = prepB.bounds;
  if (
    a.maxX - a.minX <= 2 * marginA || a.maxY - a.minY <= 2 * marginA || a.maxZ - a.minZ <= 2 * marginA ||
    b.maxX - b.minX <= 2 * marginB || b.maxY - b.minY <= 2 * marginB || b.maxZ - b.minZ <= 2 * marginB
  ) {
    return false;
  }
  const ox0 = Math.max(a.minX, b.minX), ox1 = Math.min(a.maxX, b.maxX);
  const oy0 = Math.max(a.minY, b.minY), oy1 = Math.min(a.maxY, b.maxY);
  const oz0 = Math.max(a.minZ, b.minZ), oz1 = Math.min(a.maxZ, b.maxZ);
  if (ox1 - ox0 <= 2 * touchTol || oy1 - oy0 <= 2 * touchTol || oz1 - oz0 <= 2 * touchTol) {
    return false;
  }
  const firstPrep = prepA.triCount <= prepB.triCount ? prepA : prepB;
  const firstMargin = firstPrep === prepA ? marginA : marginB;
  const secondPrep = firstPrep === prepA ? prepB : prepA;
  const secondMargin = firstPrep === prepA ? marginB : marginA;
  const boxCenter: Point = [0.5 * (ox0 + ox1), 0.5 * (oy0 + oy1), 0.5 * (oz0 + oz1)];
  const midPt: Point = midpoint3(crossPt, boxCenter);
  const candidates: Point[] = [boxCenter, midPt];
  const step = Math.max(2 * (marginA + marginB), 0.1);
  const toCenter = sub(boxCenter, crossPt);
  const L = len(toCenter);
  if (L > 1e-6) candidates.push(addScaled(crossPt, toCenter, Math.min(0.5, step / L)));
  for (let ci = 0; ci < candidates.length; ci++) {
    const pt = candidates[ci];
    if (isPointStrictlyInsideMesh(pt, firstPrep, firstMargin) && isPointStrictlyInsideMesh(pt, secondPrep, secondMargin)) {
      return true;
    }
  }
  return false;
}

function countNonPlanarFaces(brep: Brep): number {
  let n = 0;
  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    if (f.analytic?.kind === 'plane') continue;
    if (f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 1) continue;
    n++;
  }
  return n;
}

function hasSolidMaterialContainment(outer: PreparedMesh, inner: PreparedMesh, touchTol: number): boolean {
  const ob = outer.bounds;
  const P = inner.mesh.positions;
  const I = inner.mesh.indices;
  const faceToShell = new Map<string, string>();
  for (let i = 0; i < inner.brep.faces.length; i++) faceToShell.set(inner.brep.faces[i].id, inner.brep.faces[i].shell);
  const shellTriRanges = new Map<string, { triStart: number; triEnd: number }[]>();
  for (let fi = 0; fi < inner.mesh.faces.length; fi++) {
    const mf = inner.mesh.faces[fi];
    const sid = faceToShell.get(mf.faceId) ?? '0';
    const triStart = Math.floor(mf.indexOffset / 3);
    const triEnd = triStart + Math.floor(mf.indexCount / 3);
    if (triEnd > triStart) appendToMapArray(shellTriRanges, sid, { triStart, triEnd });
  }
  const perShell = Math.max(4, Math.ceil(16 / Math.max(1, shellTriRanges.size)));
  for (const ranges of shellTriRanges.values()) {
    let totalTris = 0;
    for (let r = 0; r < ranges.length; r++) totalTris += ranges[r].triEnd - ranges[r].triStart;
    const stride = Math.max(1, Math.floor(totalTris / perShell));
    let seen = 0;
    let tested = 0;
    for (let r = 0; r < ranges.length && tested < perShell; r++) {
      for (let t = ranges[r].triStart; t < ranges[r].triEnd && tested < perShell; t++) {
        if ((seen++ % stride) !== 0) continue;
        const i0 = I[3 * t] * 3, i1 = I[3 * t + 1] * 3, i2 = I[3 * t + 2] * 3;
        const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2];
        const bx = P[i1], by = P[i1 + 1], bz = P[i1 + 2];
        const cx = P[i2], cy = P[i2 + 1], cz = P[i2 + 2];
        const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
        if (mx <= ob.minX || mx >= ob.maxX || my <= ob.minY || my >= ob.maxY || mz <= ob.minZ || mz >= ob.maxZ) continue;
        const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const nLen = Math.hypot(nx, ny, nz);
        const step = nLen > 1e-12 ? Math.min(1e-3, 0.05 * Math.sqrt(0.5 * nLen)) : 0;
        const pt: Point = step > 0 ? [mx - (nx / nLen) * step, my - (ny / nLen) * step, mz - (nz / nLen) * step] : [mx, my, mz];
        tested++;
        if (isPointStrictlyInsideMesh(pt, outer, touchTol)) return true;
      }
    }
  }
  return false;
}

/**
 * Watertight-mesh BVH exact clearance certificate (#6146):
 * Certifies `0.000 mm³` interference between two closed curved solids ONLY when refined dual-BVH
 * triangle-triangle minimum distance strictly exceeds conservative chordal sagitta on BOTH surfaces
 * (`dMesh > 2*(sagA + sagB) + touchTol`) AND neither solid has any shell contained in the other's
 * solid material (parity/winding against the closed mesh — hollow bores are properly NOT solid).
 */
function certifyWatertightCurvedClearance(
  brepA: Brep,
  brepB: Brep,
  touchTol: number,
  alreadyCrossedAtSegs = 0,
  projectedTris12 = 0,
): { readonly minClearanceMm: number; readonly closestPointA: Point; readonly closestPointB: Point } | null {
  if (
    alreadyCrossedAtSegs >= 12 ||
    projectedTris12 > 30_000 ||
    !brepA.shells.length || !brepB.shells.length ||
    !brepA.shells.every(s => s.closed) || !brepB.shells.every(s => s.closed)
  ) {
    return null;
  }
  const totalCurved = countNonPlanarFaces(brepA) + countNonPlanarFaces(brepB);
  for (const fineSegs of [12, 16, 24] as const) {
    if (fineSegs <= alreadyCrossedAtSegs) continue;
    if (fineSegs > 12 && totalCurved * fineSegs > 3600) break;
    const fineA = prepareClearanceMesh(brepA, fineSegs);
    const fineB = prepareClearanceMesh(brepB, fineSegs);
    const seeded = seedUpperBoundClearance(fineA.mesh.positions, fineB.mesh.positions, fineA.bounds, fineB.bounds);
    const res = dualBvhMinDistance(fineA, fineB, touchTol, true, seeded.bestSq, seeded.bestA, seeded.bestB);
    if (res.strictCrossing) return null;
    const dMesh = Math.sqrt(Math.max(0, res.bestSq));
    if (!(dMesh > touchTol)) return null;
    const sepTol = 2 * (fineA.maxCurvedSagittaMm + fineB.maxCurvedSagittaMm) + touchTol;
    if (dMesh > sepTol) {
      if (hasSolidMaterialContainment(fineA, fineB, touchTol) || hasSolidMaterialContainment(fineB, fineA, touchTol)) {
        return null;
      }
      return { minClearanceMm: dMesh, closestPointA: res.bestA, closestPointB: res.bestB };
    }
    if (fineA.triCount + fineB.triCount > 60_000) break;
  }
  return null;
}

function isPointInInnerBoreChordSliver(
  pt: Point,
  triIdx: number,
  prep: PreparedMesh,
  innerCyls: readonly AnalyticCylinderFace[],
  touchTol: number,
): boolean {
  const P = prep.mesh.positions;
  const I = prep.mesh.indices;
  const i0 = I[3 * triIdx] * 3, i1 = I[3 * triIdx + 1] * 3, i2 = I[3 * triIdx + 2] * 3;
  const v0: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
  const v1: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
  const v2: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
  const radDistSq = (q: Point, c: AnalyticCylinderFace): number => {
    const dq = sub(q, c.origin);
    const z = dot(dq, c.axis);
    return Math.max(0, dot(dq, dq) - z * z);
  };
  const zTol = touchTol + 1e-4;
  for (let ci = 0; ci < innerCyls.length; ci++) {
    const c = innerCyls[ci];
    const isCylTri = triIdx >= c.triStart && triIdx < c.triEnd;
    if (!isCylTri) {
      const z0 = dotSub(v0, c.origin, c.axis);
      const z1 = dotSub(v1, c.origin, c.axis);
      const z2 = dotSub(v2, c.origin, c.axis);
      const onMinCap = Math.abs(z0 - c.zMin) <= zTol && Math.abs(z1 - c.zMin) <= zTol && Math.abs(z2 - c.zMin) <= zTol;
      const onMaxCap = Math.abs(z0 - c.zMax) <= zTol && Math.abs(z1 - c.zMax) <= zTol && Math.abs(z2 - c.zMax) <= zTol;
      if (!onMinCap && !onMaxCap) continue;
    }
    const zPt = dotSub(pt, c.origin, c.axis);
    if (zPt < c.zMin - zTol || zPt > c.zMax + zTol) continue;
    const rPt = Math.sqrt(radDistSq(pt, c));
    if (rPt >= c.radius - 1e-6 || rPt < c.radius - c.sagitta * 1.25 - zTol) continue;
    const rVertMin = c.radius - 1e-5;
    const rVertMinSq = rVertMin * rVertMin;
    if (
      radDistSq(v0, c) >= rVertMinSq &&
      radDistSq(v1, c) >= rVertMinSq &&
      radDistSq(v2, c) >= rVertMinSq
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Computes exact analytic parallel-cylinder clearance (outer-outer and inner bore vs outer shaft)
 * across two non-interfering B-Reps, eliminating polygonal chordal sagitta under-reporting on
 * coaxial/eccentric bores (e.g. involute gear bore vs mating shaft pin, #6222) while still letting
 * any genuine closer non-cylindrical feature (keyway, flange, planar cap, skew face) win via dual-BVH.
 */
function refineAnalyticParallelCylinderClearance(
  prepA: PreparedMesh,
  prepB: PreparedMesh,
  touchTol: number,
  currentDist: number,
  sagBound: number,
  forceReplace: boolean,
): { readonly dist: number; readonly ptA: Point; readonly ptB: Point } | null {
  const nCylA = prepA.cylinders.length;
  const nCylB = prepB.cylinders.length;
  if (nCylA === 0 || nCylB === 0) return null;

  const onFace = (pt: Point, prep: PreparedMesh, c: AnalyticCylinderFace): boolean => {
    const tolM = c.sagitta * 1.25 + touchTol + 1e-4;
    const tolSq = tolM * tolM;
    const P = prep.mesh.positions;
    const I = prep.mesh.indices;
    for (let t = c.triStart; t < c.triEnd; t++) {
      const tb = prep.triBounds[t];
      if (
        pt[0] < tb.minX - tolM || pt[0] > tb.maxX + tolM ||
        pt[1] < tb.minY - tolM || pt[1] > tb.maxY + tolM ||
        pt[2] < tb.minZ - tolM || pt[2] > tb.maxZ + tolM
      ) continue;
      const i0 = I[3 * t] * 3, i1 = I[3 * t + 1] * 3, i2 = I[3 * t + 2] * 3;
      const q = closestPointOnTriangle(
        pt,
        [P[i0], P[i0 + 1], P[i0 + 2]],
        [P[i1], P[i1 + 1], P[i1 + 2]],
        [P[i2], P[i2 + 1], P[i2 + 2]],
      );
      if (distSqPt(pt, q) <= tolSq) return true;
    }
    return false;
  };

  const midRadialDir = (prep: PreparedMesh, c: AnalyticCylinderFace, origin: Point, axis: Point): Point | null => {
    const nTri = Math.max(0, c.triEnd - c.triStart);
    if (nTri <= 0) return null;
    const P = prep.mesh.positions;
    const I = prep.mesh.indices;
    const tMid = c.triStart + (nTri >> 1);
    const i0 = I[3 * tMid] * 3, i1 = I[3 * tMid + 1] * 3, i2 = I[3 * tMid + 2] * 3;
    const cx = (P[i0] + P[i1] + P[i2]) / 3 - origin[0];
    const cy = (P[i0 + 1] + P[i1 + 1] + P[i2 + 1]) / 3 - origin[1];
    const cz = (P[i0 + 2] + P[i1 + 2] + P[i2 + 2]) / 3 - origin[2];
    const pr = subScaled([cx, cy, cz], axis, dot([cx, cy, cz], axis));
    return len(pr) > 1e-9 ? unit(pr) : null;
  };

  let exactBest = Infinity;
  let exactA: Point = [0, 0, 0];
  let exactB: Point = [0, 0, 0];
  const candidateCylPairs: { readonly key: number; readonly gap: number; verified: boolean }[] = [];

  for (let ai = 0; ai < nCylA; ai++) {
    const cA = prepA.cylinders[ai];
    for (let bi = 0; bi < nCylB; bi++) {
      const cB = prepB.cylinders[bi];
      const align = dot(cA.axis, cB.axis);
      if (Math.abs(align) < 1 - 1e-7) continue;
      const axis = cA.axis;
      const bOriginRel = sub(cB.origin, cA.origin);
      const bAxialShift = dot(bOriginRel, axis);
      const bZMin = align > 0 ? bAxialShift + cB.zMin : bAxialShift - cB.zMax;
      const bZMax = align > 0 ? bAxialShift + cB.zMax : bAxialShift - cB.zMin;
      const zLo = Math.max(cA.zMin, bZMin);
      const zHi = Math.min(cA.zMax, bZMax);
      const dz = zLo <= zHi ? 0 : zLo - zHi;
      const radialVec = subScaled(bOriginRel, axis, bAxialShift);
      const dAxis = len(radialVec);
      const zA = zLo <= zHi ? 0.5 * (zLo + zHi) : (cA.zMax < bZMin ? cA.zMax : cA.zMin);
      const zB = zLo <= zHi ? zA : (cA.zMax < bZMin ? bZMin : bZMax);

      let mode: 0 | 1 | 2 | 3 = 0;
      let radialGap = Infinity;
      if (!cA.isInner && !cB.isInner && dAxis >= cA.radius + cB.radius - touchTol) {
        mode = 1;
        radialGap = Math.max(0, dAxis - cA.radius - cB.radius);
      } else if (cA.isInner && !cB.isInner && dAxis + cB.radius <= cA.radius + touchTol) {
        mode = 2;
        radialGap = Math.max(0, cA.radius - cB.radius - dAxis);
      } else if (!cA.isInner && cB.isInner && dAxis + cA.radius <= cB.radius + touchTol) {
        mode = 3;
        radialGap = Math.max(0, cB.radius - cA.radius - dAxis);
      }
      if (mode === 0) continue;

      const gap = Math.hypot(radialGap, dz);
      const pairRec = { key: ai * nCylB + bi, gap, verified: false };
      candidateCylPairs.push(pairRec);
      if (gap >= exactBest) continue;

      const candidateDirs: Point[] = [];
      if (dAxis > 1e-12) {
        candidateDirs.push(scale(radialVec, 1 / dAxis));
      } else {
        const dB = midRadialDir(prepB, cB, cA.origin, axis);
        if (dB) candidateDirs.push(dB);
        const dA = midRadialDir(prepA, cA, cA.origin, axis);
        if (dA) candidateDirs.push(dA);
        candidateDirs.push(Math.abs(axis[0]) < 0.9 ? unitCross(axis, [1, 0, 0]) : unitCross(axis, [0, 1, 0]));
      }

      for (let di = 0; di < candidateDirs.length; di++) {
        const rawDir = candidateDirs[di];
        const dir = mode === 3 && dAxis > 1e-12 ? neg(rawDir) : rawDir;
        const pAOnCyl = addScaled(addScaled(cA.origin, axis, zA), dir, cA.radius);
        const pBOnCyl = mode === 1
          ? addScaled(addScaled(cA.origin, axis, zB), dir, dAxis - cB.radius)
          : mode === 2
            ? addScaled(addScaled(cA.origin, axis, zB), dir, dAxis + cB.radius)
            : addScaled(addScaled(cA.origin, axis, zB), dir, cB.radius - dAxis);
        if (onFace(pAOnCyl, prepA, cA) && onFace(pBOnCyl, prepB, cB)) {
          exactBest = gap;
          exactA = pAOnCyl;
          exactB = pBOnCyl;
          pairRec.verified = true;
          break;
        }
      }
    }
  }

  if (!Number.isFinite(exactBest)) return null;
  if (!forceReplace && exactBest <= currentDist) {
    return { dist: exactBest, ptA: exactA, ptB: exactB };
  }
  if (!forceReplace && exactBest - currentDist > sagBound + touchTol * 2 + 1e-4) {
    return null;
  }

  // Only skip cylinder pairs whose witness was verified on both faces OR whose triangle-inequality
  // lower bound is already >= exactBest (never skip an unverified partial-arc pair with gap < exactBest).
  const coveredCylPairs = new Set<number>();
  for (let i = 0; i < candidateCylPairs.length; i++) {
    const rec = candidateCylPairs[i];
    if (rec.verified || rec.gap >= exactBest - 1e-9) {
      coveredCylPairs.add(rec.key);
    }
  }

  const triCylA = new Int32Array(prepA.triCount).fill(-1);
  const innerCylsA: AnalyticCylinderFace[] = [];
  for (let ai = 0; ai < nCylA; ai++) {
    const c = prepA.cylinders[ai];
    if (c.isInner) innerCylsA.push(c);
    for (let t = c.triStart; t < c.triEnd && t < prepA.triCount; t++) triCylA[t] = ai;
  }
  const triCylB = new Int32Array(prepB.triCount).fill(-1);
  const innerCylsB: AnalyticCylinderFace[] = [];
  for (let bi = 0; bi < nCylB; bi++) {
    const c = prepB.cylinders[bi];
    if (c.isInner) innerCylsB.push(c);
    for (let t = c.triStart; t < c.triEnd && t < prepB.triCount; t++) triCylB[t] = bi;
  }

  const skipTriPair = (ta: number, tb: number): boolean => {
    const ci = triCylA[ta];
    const cj = triCylB[tb];
    return ci >= 0 && cj >= 0 && coveredCylPairs.has(ci * nCylB + cj);
  };
  const acceptCandidate = (ta: number, tb: number, ptA: Point, ptB: Point): boolean => {
    if (innerCylsA.length > 0 && isPointInInnerBoreChordSliver(ptA, ta, prepA, innerCylsA, touchTol)) return false;
    if (innerCylsB.length > 0 && isPointInInnerBoreChordSliver(ptB, tb, prepB, innerCylsB, touchTol)) return false;
    return true;
  };
  const verifyRes = dualBvhMinDistance(
    prepA,
    prepB,
    touchTol,
    false,
    exactBest * exactBest,
    exactA,
    exactB,
    true,
    skipTriPair,
    acceptCandidate,
  );
  return {
    dist: Math.sqrt(Math.max(0, verifyRes.bestSq)),
    ptA: verifyRes.bestA,
    ptB: verifyRes.bestB,
  };
}

function measurePreparedClearance(
  prepA: PreparedMesh,
  prepB: PreparedMesh,
  touchTol: number,
  exactCurvedBoolean = true,
  pairBudgetMs = 5000,
  computeExactVolume = false,
  exactBooleanDisjoint = false,
): ClearanceResult3D {
  const PA = prepA.mesh.positions;
  const PB = prepB.mesh.positions;
  const boxGapSq = aabbDistSq(prepA.bounds, prepB.bounds);
  const aabbOverlap = boxGapSq <= touchTol * touchTol;
  const seeded = seedUpperBoundClearance(PA, PB, prepA.bounds, prepB.bounds);
  const bvhRes = dualBvhMinDistance(prepA, prepB, touchTol, aabbOverlap, seeded.bestSq, seeded.bestA, seeded.bestB);
  let bestSq = bvhRes.bestSq;
  let bestA: Point = bvhRes.bestA;
  let bestB: Point = bvhRes.bestB;
  const strictCrossing = bvhRes.strictCrossing;
  const crossingPairSagitta = bvhRes.crossingPairSagitta;

  let contained = false;
  if (!strictCrossing && aabbOverlap) {
    const a = prepA.bounds, b = prepB.bounds;
    const x0 = Math.max(a.minX, b.minX), x1 = Math.min(a.maxX, b.maxX);
    const y0 = Math.max(a.minY, b.minY), y1 = Math.min(a.maxY, b.maxY);
    const z0 = Math.max(a.minZ, b.minZ), z1 = Math.min(a.maxZ, b.maxZ);
    // Test the lower-triangle-count mesh first so points outside a small tower reject in O(log T_small) before touching a 20k-tri SubD mesh.
    const firstPrep = prepA.triCount <= prepB.triCount ? prepA : prepB;
    const secondPrep = firstPrep === prepA ? prepB : prepA;
    const probe = (pt: Point): boolean => {
      if (!isPointStrictlyInsideMesh(pt, firstPrep, touchTol) || !isPointStrictlyInsideMesh(pt, secondPrep, touchTol)) return false;
      contained = true; bestSq = 0; bestA = pt; bestB = pt; return true;
    };
    let hit = probe([0.5 * (x0 + x1), 0.5 * (y0 + y1), 0.5 * (z0 + z1)])
      || probe([0.5 * (a.minX + a.maxX), 0.5 * (a.minY + a.maxY), 0.5 * (a.minZ + a.maxZ)])
      || probe([0.5 * (b.minX + b.maxX), 0.5 * (b.minY + b.maxY), 0.5 * (b.minZ + b.maxZ)]);
    if (!hit && x1 - x0 > 2 * touchTol && y1 - y0 > 2 * touchTol && z1 - z0 > 2 * touchTol) {
      for (let i = 0; i < 27; i++) {
        if (i !== 13 && probe([x0 + (x1 - x0) * ((i % 3) + 1) * 0.25, y0 + (y1 - y0) * ((Math.floor(i / 3) % 3) + 1) * 0.25, z0 + (z1 - z0) * (Math.floor(i / 9) + 1) * 0.25])) {
          hit = true;
          break;
        }
      }
    }
    // Disjoint multi-shell bodies (e.g. patterned ticks or multi-component unions) have empty gaps at the combined AABB center.
    if (!hit && (prepA.brep.shells.length > 1 || prepB.brep.shells.length > 1)) {
      const shellsA = shellBoundsOf(prepA);
      const shellsB = shellBoundsOf(prepB);
      for (let i = 0; i < shellsA.length && !hit; i++) {
        const sa = shellsA[i];
        for (let j = 0; j < shellsB.length; j++) {
          const sb = shellsB[j];
          const sx0 = Math.max(sa.minX, sb.minX), sx1 = Math.min(sa.maxX, sb.maxX);
          const sy0 = Math.max(sa.minY, sb.minY), sy1 = Math.min(sa.maxY, sb.maxY);
          const sz0 = Math.max(sa.minZ, sb.minZ), sz1 = Math.min(sa.maxZ, sb.maxZ);
          if (sx1 - sx0 > 2 * touchTol && sy1 - sy0 > 2 * touchTol && sz1 - sz0 > 2 * touchTol) {
            if (probe([0.5 * (sx0 + sx1), 0.5 * (sy0 + sy1), 0.5 * (sz0 + sz1)])) {
              hit = true;
              break;
            }
          }
        }
      }
    }
    // Non-convex / empty-kernel coplanar overlaps where AABB centers lie outside solid interior.
    if (!hit && bestSq <= touchTol * touchTol && x1 - x0 > 2 * touchTol && y1 - y0 > 2 * touchTol && z1 - z0 > 2 * touchTol) {
      const ov: TriAabb = { minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1 };
      hit = probeTriangleInwardWitness(firstPrep, ov, touchTol, probe)
        || probeTriangleInwardWitness(secondPrep, ov, touchTol, probe);
    }
  }

  const dist = Math.sqrt(Math.max(0, bestSq));
  let interfering = strictCrossing || contained;
  let finalDist = interfering ? 0 : dist;
  let finalA = bestA;
  let finalB = bestB;

  // Analytic curved-surface refinement (#4328):
  // Skip expensive 3D NURBS/B-Rep `booleanAnalytic` CSG whenever:
  // (1) `strictCrossing` already occurred on planar triangles (`crossingPairSagitta <= touchTol * 0.5`, zero chord error),
  // (2) expanded AABBs are provably disjoint (`boxGapSq > (sagBound + touchTol)^2`, #4904),
  // (3) an interior witness point lies strictly inside both solids beyond `maxCurvedSagittaMm + touchTol` (provable true penetration), or
  // (4) `exactCurvedBoolean === false` on high-face-count (`> 48` combined faces) SubD/architectural solids.
  let exactIntersectionVolumeMm3: number | undefined;
  let exactIntersectionAreaMm2: number | undefined;
  let exactIntersectionDepthMm: number | undefined;
  let exactBooleanChecked = false;
  let cylRefined = false;
  let certifiedMeshClearance: { readonly minClearanceMm: number; readonly closestPointA: Point; readonly closestPointB: Point } | null = null;
  const sagBound = prepA.maxCurvedSagittaMm + prepB.maxCurvedSagittaMm;
  const planarCrossingExact = strictCrossing && crossingPairSagitta <= touchTol * 0.5;
  const curSegs = Math.min(prepA.segs, prepB.segs);
  const crossedSegs = strictCrossing ? curSegs : 0;
  const projectedTris12 = (prepA.triCount + prepB.triCount) * (12 / Math.max(1, curSegs));
  // Fast zero-re-tessellation certificate when caller already supplied a fine (>= 12) closed mesh
  // whose dual-BVH minimum distance strictly exceeds 2*(sagA + sagB) + touchTol with no solid containment.
  if (
    exactCurvedBoolean &&
    !interfering &&
    !strictCrossing &&
    Math.min(prepA.segs, prepB.segs) >= 12 &&
    dist > 2 * sagBound + touchTol &&
    prepA.brep.shells.length > 0 && prepB.brep.shells.length > 0 &&
    prepA.brep.shells.every(s => s.closed) && prepB.brep.shells.every(s => s.closed) &&
    !hasSolidMaterialContainment(prepA, prepB, touchTol) &&
    !hasSolidMaterialContainment(prepB, prepA, touchTol)
  ) {
    exactBooleanChecked = true;
    exactIntersectionVolumeMm3 = 0;
  }
  if (
    exactCurvedBoolean &&
    !exactBooleanChecked &&
    !planarCrossingExact &&
    sagBound > touchTol * 0.5 &&
    (interfering || dist <= sagBound * 2.5 + touchTol)
  ) {
    let booleanConfirmed: boolean | null = null;
    let interPt: Point | null = null;
    let exactAabbDisjoint = false;
    let exactAabbGapSq = 0;
    const facePairProduct = prepA.brep.faces.length * prepB.brep.faces.length;
    const maxCurveExpansion = sagBound + touchTol;
    if (boxGapSq > maxCurveExpansion * maxCurveExpansion) {
      booleanConfirmed = false;
    } else {
      const exA = exactBoundsOf(prepA);
      const exB = exactBoundsOf(prepB);
      const exDx = Math.min(exA.max[0], exB.max[0]) - Math.max(exA.min[0], exB.min[0]);
      const exDy = Math.min(exA.max[1], exB.max[1]) - Math.max(exA.min[1], exB.min[1]);
      const exDz = Math.min(exA.max[2], exB.max[2]) - Math.max(exA.min[2], exB.min[2]);
      const exOverlapVol = exDx > 0 && exDy > 0 && exDz > 0 ? exDx * exDy * exDz : 0;
      if (exOverlapVol <= 1e-9) {
        // Exact curved AABBs enclose at most <= 1e-9 mm³ (far below the 1e-6 mm³ interference threshold).
        exactAabbDisjoint = true;
        exactAabbGapSq = Math.max(0, -exDx) ** 2 + Math.max(0, -exDy) ** 2 + Math.max(0, -exDz) ** 2;
        booleanConfirmed = false;
        exactBooleanChecked = true;
        exactIntersectionVolumeMm3 = 0;
      }
    }
    if (booleanConfirmed === null && interfering && hasDeepInteriorWitnessBeyondSagitta(prepA, prepB, bestA, touchTol)) {
      booleanConfirmed = true;
    }
    // Pre-Boolean watertight-mesh clearance certificate on complex curved pairs (e.g. coaxial hollow pipes, #6146):
    // proves zero interference in ~150 ms without hitting exact Boolean complexity caps or budget timeouts.
    if (booleanConfirmed === null && facePairProduct > 1024) {
      const cert = certifyWatertightCurvedClearance(prepA.brep, prepB.brep, touchTol, crossedSegs, projectedTris12);
      if (cert) {
        certifiedMeshClearance = cert;
        booleanConfirmed = false;
        exactBooleanChecked = true;
        exactIntersectionVolumeMm3 = 0;
      }
    }
    if (exactBooleanDisjoint) {
      booleanConfirmed = false;
      exactBooleanChecked = true;
      exactIntersectionVolumeMm3 = 0;
    }
    if (booleanConfirmed === null && facePairProduct <= 4096) {
      let outerCancelled = false;
      try {
        const budget = Number.isFinite(pairBudgetMs) && pairBudgetMs > 0 ? pairBudgetMs : 5000;
        const inter = withOperationDeadline(budget, deadline => {
          try {
            return booleanAnalytic(prepA.brep, prepB.brep, 'intersection', { id: 'clearance_exact_inter' });
          } catch (err) {
            if (deadline.outerAborted()) outerCancelled = true;
            throw err;
          }
        });
        exactBooleanChecked = true;
        if (inter.bodies.length > 0 && inter.faces.length > 0) {
          const vol = brepMassProperties(inter, 1).volume;
          if (Number.isFinite(vol) && vol > 1e-6) {
            booleanConfirmed = true;
            exactIntersectionVolumeMm3 = vol;
            try { exactIntersectionAreaMm2 = brepSurfaceArea(inter); } catch { exactIntersectionAreaMm2 = 0; }
            exactIntersectionDepthMm = computeIntersectionDepthMm(inter, prepA.brep, prepB.brep);
            if (inter.vertices.length > 0) {
              let sx = 0, sy = 0, sz = 0;
              for (const v of inter.vertices) { sx += v.point[0]; sy += v.point[1]; sz += v.point[2]; }
              const inv = 1 / inter.vertices.length;
              interPt = [sx * inv, sy * inv, sz * inv];
            }
          } else {
            booleanConfirmed = false;
            exactIntersectionVolumeMm3 = 0;
          }
        } else {
          booleanConfirmed = false;
          exactIntersectionVolumeMm3 = 0;
        }
      } catch (err) {
        if (outerCancelled) throw err;
        booleanConfirmed = null;
      }
    }
    // Fallback certificate if exact Boolean exceeded budget or failed on a <= 1024 curved pair.
    if (booleanConfirmed === null && facePairProduct <= 1024) {
      const cert = certifyWatertightCurvedClearance(prepA.brep, prepB.brep, touchTol, crossedSegs, projectedTris12);
      if (cert) {
        certifiedMeshClearance = cert;
        booleanConfirmed = false;
        exactBooleanChecked = true;
        exactIntersectionVolumeMm3 = 0;
      }
    }

    if (booleanConfirmed === true) {
      interfering = true;
      finalDist = 0;
      if (interPt) { finalA = interPt; finalB = interPt; }
    } else if (booleanConfirmed === false) {
      interfering = false;
      if (certifiedMeshClearance) {
        finalDist = certifiedMeshClearance.minClearanceMm;
        finalA = certifiedMeshClearance.closestPointA;
        finalB = certifiedMeshClearance.closestPointB;
      } else {
        const refined = refineAnalyticParallelCylinderClearance(
          prepA,
          prepB,
          touchTol,
          finalDist,
          sagBound,
          strictCrossing || contained,
        );
        cylRefined = true;
        if (refined) {
          finalDist = refined.dist;
          finalA = refined.ptA;
          finalB = refined.ptB;
        } else if (exactAabbDisjoint && exactAabbGapSq === 0) {
          // Exact flush contact on an axis-aligned separating plane: skip fine tessellation.
          finalDist = 0;
        } else if (strictCrossing || contained) {
          // Non-cylindrical curved false-positive: re-measure at higher angular resolution with dual-BVH acceleration.
          const fineSegs = clamp(prepA.segs * 3, 24, 48);
          const fineA = prepareClearanceMesh(prepA.brep, fineSegs);
          const fineB = prepareClearanceMesh(prepB.brep, fineSegs);
          const fineRes = dualBvhMinDistance(fineA, fineB, touchTol, false, Infinity, finalA, finalB, true);
          if (Number.isFinite(fineRes.bestSq)) {
            finalDist = Math.sqrt(Math.max(0, fineRes.bestSq));
            finalA = fineRes.bestA;
            finalB = fineRes.bestB;
          }
        }
      }
    }
  }

  // Even when `exactCurvedBoolean` was false, never emit a coarse-tessellation chord false-positive
  // interference/deferred result on closed curved solids that pass the watertight-mesh clearance certificate (#6146).
  if (interfering && !exactBooleanChecked && !planarCrossingExact && sagBound > touchTol * 0.5) {
    const cert = certifyWatertightCurvedClearance(prepA.brep, prepB.brep, touchTol, crossedSegs, projectedTris12);
    if (cert) {
      interfering = false;
      exactBooleanChecked = true;
      exactIntersectionVolumeMm3 = 0;
      finalDist = cert.minClearanceMm;
      finalA = cert.closestPointA;
      finalB = cert.closestPointB;
    }
  }

  let exactVolumeDeferred = false;
  if (interfering && !exactBooleanChecked && computeExactVolume) {
    const hasCurved = countNonPlanarFaces(prepA.brep) > 0 || countNonPlanarFaces(prepB.brep) > 0;
    const facePairProduct = prepA.brep.faces.length * prepB.brep.faces.length;
    // Skip expensive exact 3D NURBS CSG volume on high-face-count curved pairs (e.g. worm + worm_wheel)
    // and always enforce a wall-clock deadline so interference volume queries can never hang (#5963).
    if (!hasCurved || facePairProduct <= 4096) {
      let outerCancelled = false;
      try {
        const budget = Number.isFinite(pairBudgetMs) && pairBudgetMs > 0 ? pairBudgetMs : 1500;
        const inter = withOperationDeadline(budget, deadline => {
          try {
            return booleanAnalytic(prepA.brep, prepB.brep, 'intersection', { id: 'clearance_exact_vol' });
          } catch (err) {
            if (deadline.outerAborted()) outerCancelled = true;
            throw err;
          }
        });
        exactBooleanChecked = true;
        if (inter.bodies.length > 0 && inter.faces.length > 0) {
          const vol = brepMassProperties(inter, 1).volume;
          exactIntersectionVolumeMm3 = Number.isFinite(vol) && vol > 0 ? vol : 0;
        } else {
          exactIntersectionVolumeMm3 = 0;
        }
        if ((exactIntersectionVolumeMm3 ?? 0) <= 1e-6 && !planarCrossingExact && sagBound > touchTol * 0.5) {
          interfering = false;
        }
      } catch (err) {
        if (outerCancelled) throw err;
        exactVolumeDeferred = true;
      }
    } else {
      exactVolumeDeferred = true;
    }
  }

  // Always refine non-interfering parallel analytic cylinder pairs (e.g. gear bore vs coaxial/eccentric shaft pin,
  // or cylinder + arc_collar saddle) so coarse-tessellation chordal sagitta never under- or over-reports clearance (#6222).
  // Skip when `certifiedMeshClearance` already refined a curved NURBS pair at fine angular resolution (#6146).
  if (!interfering && !cylRefined && !certifiedMeshClearance && prepA.cylinders.length > 0 && prepB.cylinders.length > 0) {
    const refined = refineAnalyticParallelCylinderClearance(
      prepA,
      prepB,
      touchTol,
      finalDist,
      sagBound,
      strictCrossing || contained,
    );
    if (refined) {
      finalDist = refined.dist;
      finalA = refined.ptA;
      finalB = refined.ptB;
    }
  }

  return {
    interfering,
    minClearanceMm: interfering ? 0 : finalDist,
    closestPointA: cleanPt(finalA),
    closestPointB: cleanPt(finalB),
    ...(exactBooleanChecked ? {
      exactBooleanChecked: true,
      exactIntersectionVolumeMm3: exactIntersectionVolumeMm3 ?? 0,
      ...(exactIntersectionAreaMm2 !== undefined ? { exactIntersectionAreaMm2 } : {}),
      ...(exactIntersectionDepthMm !== undefined ? { exactIntersectionDepthMm } : {}),
    } : {}),
    ...(exactVolumeDeferred ? { exactVolumeDeferred: true } : {}),
  };
}

/**
 * Compute geometric penetration depth (mm) of an intersection solid `inter = A ∩ B` (#5464):
 * - For a coaxial annular cylindrical overlap (e.g. press-fit pin in bore), returns the exact radial
 *   interference `rOuter - rInner`.
 * - Otherwise computes the minimum directional separating span `min_d (max(p·d) - min(p·d))` across
 *   all planar face normals, cylinder/cone axes & inter-axis vectors, sphere center vectors,
 *   edge-pair cross products, and world coordinate axes.
 */
export function computeIntersectionDepthMm(inter: Brep, brepA?: Brep, brepB?: Brep): number {
  if (!inter.faces.length) return 0;

  // 1. Collect sample points from vertices and tessellated surface mesh (captures curved extrema).
  const pts: Point[] = [];
  for (const v of inter.vertices) pts.push(v.point);
  try {
    const mesh = tessellateBrep(inter, { segmentsPerQuarter: 8 });
    const pos = mesh.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      pts.push([pos[i], pos[i + 1], pos[i + 2]]);
    }
  } catch { /* vertices alone suffice if tessellation fails */ }
  if (pts.length < 2) return 0;

  // 2. Detect coaxial annular cylindrical interference band (e.g. press-fit pin in bore).
  const cyls: { origin: Point; axis: Point; radius: number; outward: boolean }[] = [];
  const spheres: { center: Point }[] = [];
  for (const f of inter.faces) {
    const a = f.analytic;
    if (!a) continue;
    if (a.kind === 'cylinder') {
      const axLen = len(a.axis);
      if (axLen > 1e-12) {
        const ax: Point = [a.axis[0] / axLen, a.axis[1] / axLen, a.axis[2] / axLen];
        const outward = a.outward !== undefined ? a.outward > 0 : f.sense !== 'reversed';
        cyls.push({ origin: a.origin, axis: ax, radius: a.radius, outward });
      }
    } else if (a.kind === 'sphere') {
      spheres.push({ center: a.center });
    }
  }
  let bestRadialBand = Infinity;
  for (let i = 0; i < cyls.length; i++) {
    for (let j = i + 1; j < cyls.length; j++) {
      const c1 = cyls[i], c2 = cyls[j];
      if (c1.outward === c2.outward) continue;
      if (Math.abs(dot(c1.axis, c2.axis)) < 1 - 1e-5) continue;
      const diff = sub(c2.origin, c1.origin);
      const proj = dot(diff, c1.axis);
      const perpSq = Math.max(0, dot(diff, diff) - proj * proj);
      if (perpSq > 1e-6) continue;
      const rIn = c1.outward ? c2.radius : c1.radius;
      const rOut = c1.outward ? c1.radius : c2.radius;
      const dr = rOut - rIn;
      if (!(dr > 1e-9) || dr >= bestRadialBand) continue;
      // Confirm all exact B-Rep vertices of `inter` stay within the coaxial radial band [rIn, rOut].
      const bandTol = Math.max(1e-3, dr * 0.05);
      let allInBand = inter.vertices.length > 0;
      for (let k = 0; k < inter.vertices.length; k++) {
        const dp = sub(inter.vertices[k].point, c1.origin);
        const h = dot(dp, c1.axis);
        const r = Math.sqrt(Math.max(0, dot(dp, dp) - h * h));
        if (r < rIn - bandTol || r > rOut + bandTol) { allInBand = false; break; }
      }
      if (allInBand) bestRadialBand = dr;
    }
  }

  // 3. Collect deduplicated unit candidate separating directions.
  const dirs: Point[] = [];
  const addDir = (raw: Point) => {
    const l = len(raw);
    if (!(l > 1e-9)) return;
    const d: Point = [raw[0] / l, raw[1] / l, raw[2] / l];
    for (let i = 0; i < dirs.length; i++) {
      if (Math.abs(dot(dirs[i], d)) >= 1 - 1e-6) return;
    }
    dirs.push(d);
  };
  addDir([1, 0, 0]);
  addDir([0, 1, 0]);
  addDir([0, 0, 1]);

  const addPlanarNormals = (b?: Brep) => {
    if (!b) return;
    for (const f of b.faces) {
      if (f.analytic?.kind === 'plane') addDir(f.analytic.normal);
    }
  };
  addPlanarNormals(inter);
  addPlanarNormals(brepA);
  addPlanarNormals(brepB);

  for (let i = 0; i < cyls.length; i++) {
    addDir(cyls[i].axis);
    for (let j = i + 1; j < cyls.length; j++) {
      if (Math.abs(dot(cyls[i].axis, cyls[j].axis)) >= 1 - 1e-5) {
        const diff = sub(cyls[j].origin, cyls[i].origin);
        const proj = dot(diff, cyls[i].axis);
        addDir([
          diff[0] - proj * cyls[i].axis[0],
          diff[1] - proj * cyls[i].axis[1],
          diff[2] - proj * cyls[i].axis[2],
        ]);
      }
    }
  }
  for (let i = 0; i < spheres.length; i++) {
    for (let j = i + 1; j < spheres.length; j++) {
      addDir(sub(spheres[j].center, spheres[i].center));
    }
  }

  // Add cross products of distinct linear edge directions on `inter` (capped for speed).
  const edgeDirs: Point[] = [];
  for (const e of inter.edges) {
    if (edgeDirs.length >= 12) break;
    if (e.curve.degree === 1 && e.curve.controlPoints.length >= 2) {
      const ed = sub(e.curve.controlPoints[e.curve.controlPoints.length - 1], e.curve.controlPoints[0]);
      const el = len(ed);
      if (el > 1e-9) {
        const u: Point = [ed[0] / el, ed[1] / el, ed[2] / el];
        if (!edgeDirs.some(prev => Math.abs(dot(prev, u)) >= 1 - 1e-5)) edgeDirs.push(u);
      }
    }
  }
  for (let i = 0; i < edgeDirs.length; i++) {
    for (let j = i + 1; j < edgeDirs.length; j++) {
      addDir(cross(edgeDirs[i], edgeDirs[j]));
    }
  }

  // 4. Compute minimum directional span across all candidate separating axes.
  let minSpan = Infinity;
  for (let di = 0; di < dirs.length; di++) {
    const d = dirs[di];
    let lo = Infinity, hi = -Infinity;
    for (let pi = 0; pi < pts.length; pi++) {
      const p = pts[pi];
      const v = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = hi - lo;
    if (span < minSpan) minSpan = span;
  }

  const best = Math.min(bestRadialBand, minSpan);
  return Number.isFinite(best) && best > 0 ? best : 0;
}

function assertClearanceBrep(brep: unknown, label: string): asserts brep is Brep {
  if (
    !brep
    || typeof brep !== 'object'
    || !Array.isArray((brep as Brep).faces)
    || !Array.isArray((brep as Brep).vertices)
    || (brep as Brep).faces.length === 0
  ) {
    throw new BrepError('INPUT', `measureMinClearance: ${label} must be a non-empty B-rep`);
  }
}

/** Measure exact surface-to-surface minimum clearance (mm) and solid interference between two 3D B-Rep solids. */
export function measureMinClearance(
  brepA: Brep,
  brepB: Brep,
  options: ClearanceOptions = {},
): ClearanceResult3D {
  assertClearanceBrep(brepA, 'brepA');
  assertClearanceBrep(brepB, 'brepB');
  const segsA = options.segmentsPerQuarter ?? (brepA.faces.length > 120 ? 2 : brepA.faces.length > 48 ? 4 : 8);
  const segsB = options.segmentsPerQuarter ?? (brepB.faces.length > 120 ? 2 : brepB.faces.length > 48 ? 4 : 8);
  const touchTol = options.touchToleranceMm ?? 1e-3;
  return measurePreparedClearance(
    prepareClearanceMesh(brepA, segsA),
    prepareClearanceMesh(brepB, segsB),
    touchTol,
    options.exactCurvedBoolean !== false,
    options.pairBudgetMs,
    options.computeExactVolume === true,
    options.exactBooleanDisjoint === true,
  );
}

/** Check pairwise interference and minimum surface clearance across a list of positioned assembly B-Rep instances. */
export function checkAssemblyInterference(
  instances: readonly { readonly id: string; readonly brep: Brep }[],
  options: ClearanceOptions & { readonly ignorePairs?: readonly (readonly [string, string])[] } = {},
): AssemblyInterferenceReport {
  const segs = options.segmentsPerQuarter ?? 8;
  const touchTol = options.touchToleranceMm ?? 1e-3;
  const ignored = new Set<string>();
  for (const [a, b] of options.ignorePairs ?? []) {
    ignored.add(a < b ? `${a}\0${b}` : `${b}\0${a}`);
  }
  const prepared = instances.map(inst => {
    const bodySegs = options.segmentsPerQuarter ?? (inst.brep.faces.length > 120 ? 2 : inst.brep.faces.length > 48 ? 4 : segs);
    return { id: inst.id, prep: prepareClearanceMesh(inst.brep, bodySegs) };
  });
  const pairs: AssemblyInterferencePair[] = [];
  let minClearanceMm = Infinity;
  let interferingPairCount = 0;

  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const a = prepared[i];
      const b = prepared[j];
      const key = a.id < b.id ? `${a.id}\0${b.id}` : `${b.id}\0${a.id}`;
      if (ignored.has(key)) continue;
      const fastLargeAsm = prepared.length > 24;
      let res: ClearanceResult3D;
      if (fastLargeAsm) {
        const boxGap = Math.sqrt(aabbDistSq(a.prep.bounds, b.prep.bounds));
        const sagPad = a.prep.maxCurvedSagittaMm + b.prep.maxCurvedSagittaMm + touchTol + 1;
        if (Number.isFinite(minClearanceMm) && boxGap > minClearanceMm + sagPad) {
          const seeded = seedUpperBoundClearance(a.prep.mesh.positions, b.prep.mesh.positions, a.prep.bounds, b.prep.bounds);
          res = {
            interfering: false,
            minClearanceMm: Math.max(boxGap, Math.sqrt(Math.max(0, seeded.bestSq))),
            closestPointA: cleanPt(seeded.bestA),
            closestPointB: cleanPt(seeded.bestB),
          };
        } else {
          res = measurePreparedClearance(a.prep, b.prep, touchTol, options.exactCurvedBoolean !== false, options.pairBudgetMs);
        }
      } else {
        res = measurePreparedClearance(a.prep, b.prep, touchTol, options.exactCurvedBoolean !== false, options.pairBudgetMs);
      }
      pairs.push({
        idA: a.id,
        idB: b.id,
        interfering: res.interfering,
        minClearanceMm: res.minClearanceMm,
        closestPointA: res.closestPointA,
        closestPointB: res.closestPointB,
        ...(res.exactBooleanChecked ? {
          exactBooleanChecked: true,
          exactIntersectionVolumeMm3: res.exactIntersectionVolumeMm3,
          ...(res.exactIntersectionAreaMm2 !== undefined ? { exactIntersectionAreaMm2: res.exactIntersectionAreaMm2 } : {}),
          ...(res.exactIntersectionDepthMm !== undefined ? { exactIntersectionDepthMm: res.exactIntersectionDepthMm } : {}),
        } : {}),
      });
      if (res.interfering) interferingPairCount++;
      if (res.minClearanceMm < minClearanceMm) minClearanceMm = res.minClearanceMm;
    }
  }

  return {
    hasInterference: interferingPairCount > 0,
    interferingPairCount,
    minClearanceMm: pairs.length === 0 ? Infinity : minClearanceMm,
    pairs,
  };
}

/**
 * End-to-end semantic anchored assembly solver:
 * compiles anchor-based mates (`rigid`, `coincident`, `concentric`, `distance`, `revolute`, `slider`),
 * solves SE(3) poses with `solveAssemblyMates3D`, transforms every instance's B-Rep & world anchors,
 * and evaluates pairwise solid interference & minimum clearance.
 */
export function solveAnchoredAssembly(spec: AnchoredAssemblySpec): SolvedAnchoredAssembly {
  const partsById = new Map<string, AnchoredPart>();
  for (const p of spec.parts) {
    if (partsById.has(p.id)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate part id "${p.id}"`);
    }
    partsById.set(p.id, p);
  }
  const instPartMap = new Map<string, AnchoredPart>();
  const bodies: AssemblyBody3D[] = spec.instances.map(inst => {
    const part = partsById.get(inst.partId);
    if (!part) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.REFERENCE, `instance "${inst.id}" references unknown part "${inst.partId}"`);
    }
    if (instPartMap.has(inst.id)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate instance id "${inst.id}"`);
    }
    instPartMap.set(inst.id, part);
    return {
      id: inst.id,
      position: inst.initialPose?.position ?? [0, 0, 0],
      rotation: inst.initialPose?.rotation ?? IDENTITY_QUAT,
      fixed: inst.fixed ?? false,
    };
  });

  const mates: AssemblyMate3D[] = spec.mates.map(m => {
    const pA = instPartMap.get(m.instanceA);
    const pB = instPartMap.get(m.instanceB);
    if (!pA || !pB) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.REFERENCE,
        `mate "${m.id}" references unknown instance (${m.instanceA} / ${m.instanceB})`,
      );
    }
    return mateFromAnchors(m, pA, pB);
  });

  const solve = solveAssemblyMates3D({ bodies, mates }, spec.solveOptions);
  const solvedById = indexById(solve.bodies);

  const solvedInstances: SolvedAnchoredInstance[] = spec.instances.map(inst => {
    const part = instPartMap.get(inst.id)!;
    const solvedBody = solvedById.get(inst.id)!;
    const pose: RigidPose3D = { position: solvedBody.position, rotation: solvedBody.rotation };
    const brep = transformBrep(part.brep, { matrix: quatToMat3(pose.rotation), offset: pose.position });
    const worldAnchors: Record<string, PartAnchor3D> = {};
    for (const [k, anchor] of Object.entries(part.anchors)) {
      worldAnchors[k] = transformPartAnchor(anchor, pose);
    }
    return {
      id: inst.id,
      partId: inst.partId,
      pose,
      fixed: solvedBody.fixed,
      brep,
      worldAnchors,
    };
  });

  const interference =
    spec.checkInterference === false
      ? null
      : checkAssemblyInterference(solvedInstances, {
          ignorePairs: spec.ignorePairs,
          touchToleranceMm: spec.interferenceToleranceMm,
        });

  return {
    solve,
    instances: solvedInstances,
    interference,
  };
}

/** O(1) scoped index of solved assembly instances, anchors, and faces keyed by owning occurrence/instance ID (#30749). */
export interface ScopedAssemblyAnchorIndex {
  readonly instanceCount: number;
  getInstance(instanceId: string): SolvedAnchoredInstance | undefined;
  getAnchor(instanceId: string, anchorName: string): PartAnchor3D | undefined;
  getFace(instanceId: string, faceSelector: string, bodyId?: string): BrepFace | undefined;
}

const solvedAssemblyIndexCache = new WeakMap<SolvedAnchoredAssembly, ScopedAssemblyAnchorIndex>();

/**
 * Build (or retrieve cached) O(1) lookup index for a solved anchored assembly keyed by owning instance ID.
 * Eliminates O(N) instance scans and O(F) face scans on 1,000+ instance assemblies (#30749, #3363).
 */
export function createScopedAnchorIndex(assembly: SolvedAnchoredAssembly): ScopedAssemblyAnchorIndex {
  const cached = solvedAssemblyIndexCache.get(assembly);
  if (cached) return cached;
  const byInstanceId = new Map<string, SolvedAnchoredInstance>();
  for (let i = 0; i < assembly.instances.length; i++) {
    const inst = assembly.instances[i];
    byInstanceId.set(inst.id, inst);
  }
  const index: ScopedAssemblyAnchorIndex = Object.freeze({
    instanceCount: byInstanceId.size,
    getInstance: (instanceId: string) => byInstanceId.get(instanceId),
    getAnchor: (instanceId: string, anchorName: string) => {
      const inst = byInstanceId.get(instanceId);
      if (!inst) return undefined;
      return Object.prototype.hasOwnProperty.call(inst.worldAnchors, anchorName)
        ? inst.worldAnchors[anchorName]
        : undefined;
    },
    getFace: (instanceId: string, faceSelector: string, bodyId?: string) => {
      const inst = byInstanceId.get(instanceId);
      if (!inst) return undefined;
      return findFaceFast(inst.brep, faceSelector, bodyId);
    },
  });
  solvedAssemblyIndexCache.set(assembly, index);
  return index;
}

/** O(1) lookup of a world anchor scoped to a specific assembly occurrence/instance ID (#30749). */
export function lookupScopedAnchor(
  assembly: SolvedAnchoredAssembly,
  instanceId: string,
  anchorName: string,
): PartAnchor3D | undefined {
  return createScopedAnchorIndex(assembly).getAnchor(instanceId, anchorName);
}

/** O(1) lookup of a B-Rep face scoped to a specific assembly occurrence/instance ID (and optional body ID, #30749). */
export function lookupScopedFace(
  assembly: SolvedAnchoredAssembly,
  instanceId: string,
  faceSelector: string,
  bodyId?: string,
): BrepFace | undefined {
  return createScopedAnchorIndex(assembly).getFace(instanceId, faceSelector, bodyId);
}

/**
 * Derive a concentric Mate Connector (`PartAnchor3D`) from a circular or semicircular slot-arc B-Rep edge (#30992).
 * Extracts the exact arc center (`origin`), arc plane normal (`zAxis`), and exact `radius`.
 */
export function deriveEdgeAnchor(
  brep: Brep,
  edgeSelector: string,
  anchorName?: string,
  options: Pick<DeriveFaceAnchorOptions, 'flipNormal' | 'offset'> = {},
): PartAnchor3D {
  const edge = brep.edges.find(e => e.name === edgeSelector || e.id === edgeSelector)
    ?? brep.edges.find(e => e.name && e.name.split('#')[0] === edgeSelector);
  if (!edge) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.REFERENCE,
      `cannot derive edge anchor: no edge matching "${edgeSelector}"`,
    );
  }
  const circ = circleOf(edge.curve);
  if (!circ) {
    throw new CadAssemblyError(
      CadAssemblyDiagnosticCode.INPUT,
      `cannot derive concentric edge anchor: edge "${edge.name ?? edge.id}" is not a circular or semicircular arc`,
    );
  }
  const flip = options.flipNormal ? -1 : 1;
  const offset = options.offset ?? 0;
  const zAxis = cleanPt(scale(unitCross(circ.e1, circ.e2), flip));
  const origin = cleanPt(addScaled(circ.c, zAxis, offset));
  const name = anchorName?.trim() || edge.name || edge.id;
  return definePartAnchor({
    name,
    origin,
    zAxis,
    xAxis: cleanPt(unit(circ.e1)),
    kind: 'face-cylindrical',
    sourceFace: edge.name ?? edge.id,
    radius: circ.r,
  });
}
