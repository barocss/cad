/**
 * Tolerant B-Rep adaptive tolerance healing, unified NURBS×NURBS / NURBS×Analytic
 * surface-surface intersection (SSI) marching with singularity & tangent-contact
 * extraction, and tolerant boolean orchestration (#3489).
 */
import type { Curve, Point, Surface, XY } from '../types.js';
import type { ToleranceGrowthRecord } from '../exact-proof/certified-predicates.js';
import { evaluateCurve, evaluateSurface } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import {
  SurfaceIntersectionError,
  fitSynchronizedIntersectionCurve,
  intersectPatches,
  type IntersectionChain,
  type Patch,
  type SynchronizedIntersectionCurve,
} from '../intersect/surface-intersection.js';
import {
  BrepError,
  checkBrep,
  growEdgeTolerance,
  growVertexTolerance,
  type Brep,
  type BrepCheckReport,
  type BrepEdge,
  type BrepFace,
  type BrepVertex,
} from './brep-core.js';
import { analyticOfFace } from './analytic-descriptor.js';
import {
  booleanAnalytic,
  type AnalyticBooleanOperation,
  type NonManifoldMode,
} from './analytic-boolean.js';
import { transformBrep } from './brep-transform.js';
import { brepMassProperties } from './solid-mass.js';

export interface EntityToleranceViolation {
  readonly id: string;
  readonly currentTolMM: number;
  readonly measuredGapMM: number;
  readonly requiredTolMM: number;
}

export interface TolerantBrepInspection {
  readonly maxVertexGapMM: number;
  readonly maxEdgePcurveGapMM: number;
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly violatingVertices: readonly EntityToleranceViolation[];
  readonly violatingEdges: readonly EntityToleranceViolation[];
  readonly needsHealing: boolean;
}

export interface HealTolerantBrepOptions {
  /** Upper bound for adaptive per-entity tolerance growth in mm (default 0.05). */
  readonly maxToleranceMM?: number;
  /** Multiplier applied to measured gap when growing tolerance (default 1.15). */
  readonly safetyFactor?: number;
  /** Recorded reason stored in each entity's ToleranceGrowthRecord. */
  readonly reason?: string;
  /** Number of parameter samples along each coedge p-curve (default 9). */
  readonly samples?: number;
  /** If true, throw BrepError when checkBrep(healed) still reports issues. */
  readonly requireValid?: boolean;
}

export interface TolerantBrepHealResult {
  readonly brep: Brep;
  readonly healedVertexIds: readonly string[];
  readonly healedEdgeIds: readonly string[];
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly inspectionBefore: TolerantBrepInspection;
  readonly inspectionAfter: TolerantBrepInspection;
  readonly checkReport: BrepCheckReport;
}

export type SSISurfacePairKind = 'nurbs-nurbs' | 'nurbs-analytic' | 'analytic-analytic';

export type SSIContactType =
  | 'transverse'
  | 'transverse-with-singularities'
  | 'tangent-curve'
  | 'tangent-point'
  | 'coincident-overlap'
  | 'disjoint';

export interface UnifiedSSISingularity {
  readonly point: Point;
  readonly uvA: XY;
  readonly uvB: XY;
  readonly normalCrossNorm: number;
  readonly kind: 'saddle-branch' | 'tangent-touch';
}

export interface UnifiedSSIBranch {
  readonly chain: IntersectionChain;
  readonly synchronizedCurve: SynchronizedIntersectionCurve;
  readonly isTangent: boolean;
  readonly closed: boolean;
  readonly maxDeviationMM: number;
}

export interface UnifiedSSIOptions {
  readonly step?: number;
  readonly tolerance?: number;
  readonly grid?: number;
  readonly budget?: number;
  readonly seeds?: readonly Point[];
  readonly tangentSinTolerance?: number;
}

export interface UnifiedSSIResult {
  readonly pairKind: SSISurfacePairKind;
  readonly contactType: SSIContactType;
  readonly branches: readonly UnifiedSSIBranch[];
  readonly singularities: readonly UnifiedSSISingularity[];
  readonly overlapSampleCount: number;
  readonly certified: boolean;
}

export interface TolerantBooleanOptions {
  readonly id?: string;
  readonly maxToleranceMM?: number;
  readonly autoHealInputs?: boolean;
  readonly autoHealResult?: boolean;
  readonly equalDiameterEpsilonMM?: number;
  readonly nearCoplanarSnapMM?: number;
  readonly exactEdges?: boolean;
  readonly edgeFitTolerance?: number;
  readonly nonManifold?: NonManifoldMode;
}

export type TolerantBooleanStrategy =
  | 'direct'
  | 'direct+healed'
  | 'coplanar-snapped'
  | 'tangent-stabilized';

export interface TolerantBooleanResult {
  readonly brep: Brep;
  readonly strategy: TolerantBooleanStrategy;
  readonly healedInputA: boolean;
  readonly healedInputB: boolean;
  readonly healedOutput: boolean;
  readonly checkReport: BrepCheckReport;
  readonly volumeMM3: number;
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly degeneraciesDetected: readonly string[];
}

function dist3(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm3(a: readonly [number, number, number]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function safeSurfaceD1(surface: Surface, u: number, v: number): { readonly point: Point; readonly du: [number, number, number]; readonly dv: [number, number, number] } {
  const [[u0, v0], [u1, v1]] = surfaceDomain(surface);
  const cu = u < u0 ? u0 : u > u1 ? u1 : u;
  const cv = v < v0 ? v0 : v > v1 ? v1 : v;
  try {
    return evaluateSurfaceD1(surface, cu, cv);
  } catch {
    const hu = Math.max((u1 - u0) * 1e-5, 1e-7);
    const hv = Math.max((v1 - v0) * 1e-5, 1e-7);
    const ua = Math.max(u0, cu - hu);
    const ub = Math.min(u1, cu + hu);
    const va = Math.max(v0, cv - hv);
    const vb = Math.min(v1, cv + hv);
    const p = evaluateSurface(surface, cu, cv);
    const puA = evaluateSurface(surface, ua, cv);
    const puB = evaluateSurface(surface, ub, cv);
    const pvA = evaluateSurface(surface, cu, va);
    const pvB = evaluateSurface(surface, cu, vb);
    const invU = ub > ua ? 1 / (ub - ua) : 0;
    const invV = vb > va ? 1 / (vb - va) : 0;
    return {
      point: p,
      du: [(puB[0] - puA[0]) * invU, (puB[1] - puA[1]) * invU, (puB[2] - puA[2]) * invU],
      dv: [(pvB[0] - pvA[0]) * invV, (pvB[1] - pvA[1]) * invV, (pvB[2] - pvA[2]) * invV],
    };
  }
}

function unitNormalAt(surface: Surface, uv: XY): [number, number, number] {
  const d1 = safeSurfaceD1(surface, uv[0], uv[1]);
  const n = cross3(d1.du, d1.dv);
  const len = norm3(n);
  if (len <= 1e-14) return [0, 0, 1];
  return [n[0] / len, n[1] / len, n[2] / len];
}

function curveDomain(curve: Curve): [number, number] {
  const k = curve.knots;
  const p = curve.degree;
  return [k[p], k[k.length - 1 - p]];
}

function surfaceDomain(surface: Surface): [XY, XY] {
  const ku = surface.knotsU;
  const kv = surface.knotsV;
  return [
    [ku[surface.degreeU], kv[surface.degreeV]],
    [ku[ku.length - 1 - surface.degreeU], kv[kv.length - 1 - surface.degreeV]],
  ];
}

function isNurbsSurface(surface: Surface | BrepFace['surface']): surface is Surface {
  return surface.kind === 'surface';
}

function isPlanarOrQuadraticAnalytic(surface: Surface): boolean {
  const rational = surface.weights !== undefined && surface.weights.some(row => row.some(w => Math.abs(w - 1) > 1e-9));
  if (surface.degreeU <= 1 && surface.degreeV <= 1 && !rational) return true;
  if (rational && surface.degreeU <= 2 && surface.degreeV <= 2) return true;
  return false;
}

function surfacePairKind(a: Surface, b: Surface, faceA?: BrepFace, faceB?: BrepFace): SSISurfacePairKind {
  const analyticA = (faceA !== undefined && analyticOfFace(faceA) !== undefined) || isPlanarOrQuadraticAnalytic(a);
  const analyticB = (faceB !== undefined && analyticOfFace(faceB) !== undefined) || isPlanarOrQuadraticAnalytic(b);
  if (!analyticA && !analyticB) return 'nurbs-nurbs';
  if (!analyticA || !analyticB) return 'nurbs-analytic';
  return 'analytic-analytic';
}

function buildSurfacePatch(surface: Surface): Patch {
  const box = surfaceDomain(surface);
  const [lo, hi] = box;
  const clampU = (u: number): number => (u < lo[0] ? lo[0] : u > hi[0] ? hi[0] : u);
  const clampV = (v: number): number => (v < lo[1] ? lo[1] : v > hi[1] ? hi[1] : v);
  const patch: Patch & { readonly d1: (p: XY, out: Float64Array | number[]) => boolean } = {
    box,
    at: (p: XY): Point => evaluateSurface(surface, clampU(p[0]), clampV(p[1])),
    d1: (p: XY, out: Float64Array | number[]): boolean => {
      const r = safeSurfaceD1(surface, clampU(p[0]), clampV(p[1]));
      out[0] = r.point[0]; out[1] = r.point[1]; out[2] = r.point[2];
      out[3] = r.du[0]; out[4] = r.du[1]; out[5] = r.du[2];
      out[6] = r.dv[0]; out[7] = r.dv[1]; out[8] = r.dv[2];
      return true;
    },
  };
  return patch;
}

function measureBrepGaps(brep: Brep, samples: number): {
  readonly vertexGaps: Map<string, number>;
  readonly edgeGaps: Map<string, number>;
} {
  const vertexById = new Map<string, BrepVertex>();
  for (const v of brep.vertices) vertexById.set(v.id, v);
  const edgeById = new Map<string, BrepEdge>();
  for (const e of brep.edges) edgeById.set(e.id, e);
  const faceByLoop = new Map<string, BrepFace>();
  for (const f of brep.faces) {
    for (const lid of f.loops) faceByLoop.set(lid, f);
  }

  const vertexGaps = new Map<string, number>();
  const edgeGaps = new Map<string, number>();

  for (const e of brep.edges) {
    const v0 = vertexById.get(e.vertices[0]);
    const v1 = vertexById.get(e.vertices[1]);
    const [t0, t1] = curveDomain(e.curve);
    if (v0 !== undefined) {
      const g0 = dist3(evaluateCurve(e.curve, t0), v0.point);
      if (g0 > (vertexGaps.get(v0.id) ?? 0)) vertexGaps.set(v0.id, g0);
    }
    if (v1 !== undefined) {
      const g1 = dist3(evaluateCurve(e.curve, t1), v1.point);
      if (g1 > (vertexGaps.get(v1.id) ?? 0)) vertexGaps.set(v1.id, g1);
    }
  }

  const n = Math.max(3, Math.floor(samples));
  for (const co of brep.coedges) {
    if (co.pcurve == null) continue;
    const face = faceByLoop.get(co.loop);
    const edge = edgeById.get(co.edge);
    if (face === undefined || edge === undefined || !isNurbsSurface(face.surface)) continue;
    const [p0, p1] = curveDomain(co.pcurve);
    const [e0, e1] = curveDomain(edge.curve);
    const [[u0, v0], [u1, v1]] = surfaceDomain(face.surface);
    let maxGap = edgeGaps.get(edge.id) ?? 0;
    for (let i = 0; i < n; i++) {
      const frac = n === 1 ? 0.5 : i / (n - 1);
      const uvPt = evaluateCurve(co.pcurve, p0 + (p1 - p0) * frac);
      const cu = uvPt[0] < u0 ? u0 : uvPt[0] > u1 ? u1 : uvPt[0];
      const cv = uvPt[1] < v0 ? v0 : uvPt[1] > v1 ? v1 : uvPt[1];
      const onSurf = evaluateSurface(face.surface, cu, cv);
      const onEdge = evaluateCurve(edge.curve, e0 + (e1 - e0) * frac);
      const gap = dist3(onSurf, onEdge);
      if (gap > maxGap) maxGap = gap;
    }
    edgeGaps.set(edge.id, maxGap);
  }

  return { vertexGaps, edgeGaps };
}

/**
 * Inspect per-vertex and per-edge geometric residuals against their stored
 * tolerances without mutating the B-Rep (#3489).
 */
export function inspectTolerantBrep(
  brep: Brep,
  options: { readonly samples?: number; readonly safetyFactor?: number } = {},
): TolerantBrepInspection {
  const samples = options.samples ?? 9;
  const safety = options.safetyFactor ?? 1.15;
  const { vertexGaps, edgeGaps } = measureBrepGaps(brep, samples);

  let maxVertexGapMM = 0;
  let maxEdgePcurveGapMM = 0;
  let maxVertexToleranceMM = 0;
  let maxEdgeToleranceMM = 0;
  const violatingVertices: EntityToleranceViolation[] = [];
  const violatingEdges: EntityToleranceViolation[] = [];

  for (const v of brep.vertices) {
    if (v.tolerance > maxVertexToleranceMM) maxVertexToleranceMM = v.tolerance;
    const gap = vertexGaps.get(v.id) ?? 0;
    if (gap > maxVertexGapMM) maxVertexGapMM = gap;
    if (gap > v.tolerance) {
      violatingVertices.push({
        id: v.id,
        currentTolMM: v.tolerance,
        measuredGapMM: gap,
        requiredTolMM: gap * safety + 1e-12,
      });
    }
  }

  for (const e of brep.edges) {
    if (e.tolerance > maxEdgeToleranceMM) maxEdgeToleranceMM = e.tolerance;
    const gap = edgeGaps.get(e.id) ?? 0;
    if (gap > maxEdgePcurveGapMM) maxEdgePcurveGapMM = gap;
    if (gap > e.tolerance) {
      violatingEdges.push({
        id: e.id,
        currentTolMM: e.tolerance,
        measuredGapMM: gap,
        requiredTolMM: gap * safety + 1e-12,
      });
    }
  }

  return {
    maxVertexGapMM,
    maxEdgePcurveGapMM,
    maxVertexToleranceMM,
    maxEdgeToleranceMM,
    violatingVertices,
    violatingEdges,
    needsHealing: violatingVertices.length > 0 || violatingEdges.length > 0,
  };
}

/**
 * Adaptively grow per-vertex and per-edge tolerances on a B-Rep so small
 * cross-CAD numerical drift heals cleanly with full auditability (#3489).
 */
export function healTolerantBrep(
  brep: Brep,
  options: HealTolerantBrepOptions = {},
): TolerantBrepHealResult {
  const maxToleranceMM = options.maxToleranceMM ?? 0.05;
  const safetyFactor = options.safetyFactor ?? 1.15;
  const reason = options.reason ?? 'tolerant-brep-adaptive-healing';
  const samples = options.samples ?? 9;

  if (!Number.isFinite(maxToleranceMM) || maxToleranceMM <= 0) {
    throw new BrepError('INPUT', `healTolerantBrep: [INVALID_INPUT] maxToleranceMM must be positive finite (got ${maxToleranceMM})`);
  }

  const inspectionBefore = inspectTolerantBrep(brep, { samples, safetyFactor });
  const healedVertexIds: string[] = [];
  const healedEdgeIds: string[] = [];
  const ledgerAdditions: ToleranceGrowthRecord[] = [];

  const vViolationById = new Map(inspectionBefore.violatingVertices.map(v => [v.id, v]));
  const eViolationById = new Map(inspectionBefore.violatingEdges.map(e => [e.id, e]));

  const nextVertices = brep.vertices.map(v => {
    const viol = vViolationById.get(v.id);
    if (viol === undefined) return v;
    if (viol.requiredTolMM > maxToleranceMM) {
      throw new BrepError(
        'GEOMETRY',
        `healTolerantBrep: vertex ${v.id} gap ${viol.measuredGapMM.toExponential(3)} mm exceeds maxToleranceMM ${maxToleranceMM} mm`,
      );
    }
    const grown = growVertexTolerance(v, viol.requiredTolMM, {
      measuredGapMM: viol.measuredGapMM,
      reason,
      predicate: 'tolerant-brep-vertex-gap',
    });
    healedVertexIds.push(v.id);
    const rec = grown.toleranceGrowth?.[grown.toleranceGrowth.length - 1];
    if (rec !== undefined) ledgerAdditions.push(rec);
    return grown;
  });

  const nextEdges = brep.edges.map(e => {
    const viol = eViolationById.get(e.id);
    if (viol === undefined) return e;
    if (viol.requiredTolMM > maxToleranceMM) {
      throw new BrepError(
        'GEOMETRY',
        `healTolerantBrep: edge ${e.id} pcurve gap ${viol.measuredGapMM.toExponential(3)} mm exceeds maxToleranceMM ${maxToleranceMM} mm`,
      );
    }
    const grown = growEdgeTolerance(e, viol.requiredTolMM, {
      measuredGapMM: viol.measuredGapMM,
      reason,
      predicate: 'tolerant-brep-pcurve-gap',
    });
    healedEdgeIds.push(e.id);
    const rec = grown.toleranceGrowth?.[grown.toleranceGrowth.length - 1];
    if (rec !== undefined) ledgerAdditions.push(rec);
    return grown;
  });

  const healedBrep: Brep = ledgerAdditions.length === 0
    ? brep
    : {
        ...brep,
        vertices: nextVertices,
        edges: nextEdges,
        toleranceLedger: [...(brep.toleranceLedger ?? []), ...ledgerAdditions],
      };

  const inspectionAfter = inspectTolerantBrep(healedBrep, { samples, safetyFactor });
  const checkReport = checkBrep(healedBrep);
  if (options.requireValid && !checkReport.valid) {
    throw new BrepError(
      'GEOMETRY',
      `healTolerantBrep: B-Rep still invalid after adaptive tolerance healing (${checkReport.issues[0] ?? 'unknown issue'})`,
    );
  }

  return {
    brep: healedBrep,
    healedVertexIds,
    healedEdgeIds,
    maxVertexToleranceMM: inspectionAfter.maxVertexToleranceMM,
    maxEdgeToleranceMM: inspectionAfter.maxEdgeToleranceMM,
    inspectionBefore,
    inspectionAfter,
    checkReport,
  };
}

/**
 * Explicitly grow a single vertex or edge tolerance on a B-Rep with a recorded
 * audit entry in both the entity and the B-Rep toleranceLedger (#3489).
 */
export function setEntityTolerance(
  brep: Brep,
  entityKind: 'vertex' | 'edge',
  entityId: string,
  newTolMM: number,
  reason: string,
): Brep {
  if (!Number.isFinite(newTolMM) || newTolMM <= 0) {
    throw new BrepError('INPUT', `setEntityTolerance: [INVALID_INPUT] newTolMM must be positive finite (got ${newTolMM})`);
  }
  if (!reason || reason.trim().length === 0) {
    throw new BrepError('INPUT', 'setEntityTolerance: [INVALID_INPUT] reason must be non-empty');
  }
  let added: ToleranceGrowthRecord | undefined;
  if (entityKind === 'vertex') {
    let found = false;
    const vertices = brep.vertices.map(v => {
      if (v.id !== entityId) return v;
      found = true;
      const grown = growVertexTolerance(v, Math.max(v.tolerance, newTolMM), {
        measuredGapMM: newTolMM,
        reason,
      });
      added = grown.toleranceGrowth?.[grown.toleranceGrowth.length - 1];
      return grown;
    });
    if (!found) throw new BrepError('INPUT', `setEntityTolerance: vertex ${entityId} not found`);
    return {
      ...brep,
      vertices,
      toleranceLedger: added ? [...(brep.toleranceLedger ?? []), added] : brep.toleranceLedger,
    };
  }
  let found = false;
  const edges = brep.edges.map(e => {
    if (e.id !== entityId) return e;
    found = true;
    const grown = growEdgeTolerance(e, Math.max(e.tolerance, newTolMM), {
      measuredGapMM: newTolMM,
      reason,
    });
    added = grown.toleranceGrowth?.[grown.toleranceGrowth.length - 1];
    return grown;
  });
  if (!found) throw new BrepError('INPUT', `setEntityTolerance: edge ${entityId} not found`);
  return {
    ...brep,
    edges,
    toleranceLedger: added ? [...(brep.toleranceLedger ?? []), added] : brep.toleranceLedger,
  };
}

function projectPointToSurfacePatch(
  surface: Surface,
  target: Point,
  seed: XY,
  box: readonly [XY, XY],
): { readonly uv: XY; readonly point: Point; readonly distance: number } {
  let u = seed[0];
  let v = seed[1];
  const [lo, hi] = box;
  const clamp = (val: number, a: number, b: number): number => (val < a ? a : val > b ? b : val);

  for (let iter = 0; iter < 12; iter++) {
    const d1 = safeSurfaceD1(surface, u, v);
    const rx = d1.point[0] - target[0];
    const ry = d1.point[1] - target[1];
    const rz = d1.point[2] - target[2];
    const g0 = rx * d1.du[0] + ry * d1.du[1] + rz * d1.du[2];
    const g1 = rx * d1.dv[0] + ry * d1.dv[1] + rz * d1.dv[2];
    const a00 = dot3(d1.du, d1.du) + 1e-12;
    const a01 = dot3(d1.du, d1.dv);
    const a11 = dot3(d1.dv, d1.dv) + 1e-12;
    const det = a00 * a11 - a01 * a01;
    if (Math.abs(det) <= 1e-24) break;
    const du = -(a11 * g0 - a01 * g1) / det;
    const dv = -(-a01 * g0 + a00 * g1) / det;
    const curD2 = rx * rx + ry * ry + rz * rz;
    let alpha = 1;
    let accepted = false;
    while (alpha >= 1 / 16) {
      const nu = clamp(u + alpha * du, lo[0], hi[0]);
      const nv = clamp(v + alpha * dv, lo[1], hi[1]);
      const cand = evaluateSurface(surface, nu, nv);
      const nd2 = (cand[0] - target[0]) ** 2 + (cand[1] - target[1]) ** 2 + (cand[2] - target[2]) ** 2;
      if (nd2 <= curD2 + 1e-14) {
        const moved = Math.hypot(nu - u, nv - v);
        u = nu;
        v = nv;
        accepted = true;
        if (moved < 1e-11) iter = 12;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) break;
  }

  const pt = evaluateSurface(surface, u, v);
  return { uv: [u, v], point: pt, distance: dist3(pt, target) };
}

interface ContactSample {
  readonly point: Point;
  readonly uvA: XY;
  readonly uvB: XY;
  readonly normalCrossNorm: number;
  readonly iu: number;
  readonly iv: number;
}

function detectTangentAndOverlapContacts(
  surfaceA: Surface,
  surfaceB: Surface,
  tol: number,
  grid: number,
): {
  readonly samples: ContactSample[];
  readonly distinctU: number;
  readonly distinctV: number;
} {
  const [loA, hiA] = surfaceDomain(surfaceA);
  const [loB, hiB] = surfaceDomain(surfaceB);
  const nB = Math.max(8, Math.min(20, grid));
  const gridB: { readonly uv: XY; readonly pt: Point }[] = [];
  for (let i = 0; i <= nB; i++) {
    const u = loB[0] + ((hiB[0] - loB[0]) * i) / nB;
    for (let j = 0; j <= nB; j++) {
      const v = loB[1] + ((hiB[1] - loB[1]) * j) / nB;
      gridB.push({ uv: [u, v], pt: evaluateSurface(surfaceB, u, v) });
    }
  }

  const nA = Math.max(10, Math.min(24, grid));
  const contacts: ContactSample[] = [];
  const uSet = new Set<number>();
  const vSet = new Set<number>();
  const hitTol = Math.max(tol * 20, 1e-4);

  for (let iu = 0; iu <= nA; iu++) {
    const u = loA[0] + ((hiA[0] - loA[0]) * iu) / nA;
    for (let iv = 0; iv <= nA; iv++) {
      const v = loA[1] + ((hiA[1] - loA[1]) * iv) / nA;
      const pA = evaluateSurface(surfaceA, u, v);
      let bestSeed: XY = gridB[0].uv;
      let bestD2 = Infinity;
      for (const s of gridB) {
        const dx = pA[0] - s.pt[0];
        const dy = pA[1] - s.pt[1];
        const dz = pA[2] - s.pt[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestSeed = s.uv;
        }
      }
      const proj = projectPointToSurfacePatch(surfaceB, pA, bestSeed, [loB, hiB]);
      if (proj.distance <= hitTol) {
        const n1 = unitNormalAt(surfaceA, [u, v]);
        const n2 = unitNormalAt(surfaceB, proj.uv);
        const crossNorm = norm3(cross3(n1, n2));
        contacts.push({
          point: [
            0.5 * (pA[0] + proj.point[0]),
            0.5 * (pA[1] + proj.point[1]),
            0.5 * (pA[2] + proj.point[2]),
          ],
          uvA: [u, v],
          uvB: proj.uv,
          normalCrossNorm: crossNorm,
          iu,
          iv,
        });
        uSet.add(iu);
        vSet.add(iv);
      }
    }
  }

  // Refine global closest pair via alternating projection to catch isolated off-grid 0D tangent points.
  if (contacts.length === 0) {
    let bestPair: { uvA: XY; uvB: XY; d2: number } | null = null;
    for (let iu = 0; iu <= nA; iu++) {
      const u = loA[0] + ((hiA[0] - loA[0]) * iu) / nA;
      for (let iv = 0; iv <= nA; iv++) {
        const v = loA[1] + ((hiA[1] - loA[1]) * iv) / nA;
        const pA = evaluateSurface(surfaceA, u, v);
        for (const s of gridB) {
          const d2 = (pA[0] - s.pt[0]) ** 2 + (pA[1] - s.pt[1]) ** 2 + (pA[2] - s.pt[2]) ** 2;
          if (bestPair === null || d2 < bestPair.d2) bestPair = { uvA: [u, v], uvB: s.uv, d2 };
        }
      }
    }
    if (bestPair !== null) {
      let uvA: XY = bestPair.uvA;
      let uvB: XY = bestPair.uvB;
      let pA = evaluateSurface(surfaceA, uvA[0], uvA[1]);
      let pB = evaluateSurface(surfaceB, uvB[0], uvB[1]);
      for (let k = 0; k < 20; k++) {
        const prB = projectPointToSurfacePatch(surfaceB, pA, uvB, [loB, hiB]);
        uvB = prB.uv;
        pB = prB.point;
        const prA = projectPointToSurfacePatch(surfaceA, pB, uvA, [loA, hiA]);
        uvA = prA.uv;
        pA = prA.point;
      }
      if (dist3(pA, pB) <= hitTol) {
        const n1 = unitNormalAt(surfaceA, uvA);
        const n2 = unitNormalAt(surfaceB, uvB);
        contacts.push({
          point: [0.5 * (pA[0] + pB[0]), 0.5 * (pA[1] + pB[1]), 0.5 * (pA[2] + pB[2])],
          uvA,
          uvB,
          normalCrossNorm: norm3(cross3(n1, n2)),
          iu: 0,
          iv: 0,
        });
        uSet.add(0);
        vSet.add(0);
      }
    }
  }
  return { samples: contacts, distinctU: uSet.size, distinctV: vSet.size };
}

function orderContactSamplesIntoChain(samples: readonly ContactSample[]): IntersectionChain {
  const remaining = [...samples];
  // Start from an extremal endpoint to avoid splitting an open curve in the middle.
  let startIdx = 0;
  let bestDist = -1;
  const centroid: Point = [
    remaining.reduce((s, c) => s + c.point[0], 0) / remaining.length,
    remaining.reduce((s, c) => s + c.point[1], 0) / remaining.length,
    remaining.reduce((s, c) => s + c.point[2], 0) / remaining.length,
  ];
  for (let i = 0; i < remaining.length; i++) {
    const d = dist3(remaining[i].point, centroid);
    if (d > bestDist) {
      bestDist = d;
      startIdx = i;
    }
  }

  const ordered: ContactSample[] = [remaining.splice(startIdx, 1)[0]];
  while (remaining.length > 0) {
    const tail = ordered[ordered.length - 1];
    let nearIdx = 0;
    let nearD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = dist3(tail.point, remaining[i].point);
      if (d < nearD) {
        nearD = d;
        nearIdx = i;
      }
    }
    ordered.push(remaining.splice(nearIdx, 1)[0]);
  }

  const points = ordered.map(o => o.point);
  const uvA = ordered.map(o => o.uvA);
  const uvB = ordered.map(o => o.uvB);
  const tangents: Point[] = points.map((pt, i) => {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const dz = next[2] - prev[2];
    const len = Math.hypot(dx, dy, dz);
    return len > 1e-12 ? [dx / len, dy / len, dz / len] : [1, 0, 0];
  });
  const closed = points.length >= 4 && dist3(points[0], points[points.length - 1]) < 2 * dist3(points[0], points[1]);
  return { points, tangents, closed, uvA, uvB };
}

/**
 * Unified surface-surface intersection (SSI) solver for NURBS×NURBS,
 * NURBS×Analytic, and Analytic×Analytic surface pairs with singularity branching,
 * grazing/tangent-contact curve extraction, and synchronized dual p-curves (#3489).
 */
export function solveUnifiedSSI(
  surfaceA: Surface,
  surfaceB: Surface,
  options: UnifiedSSIOptions = {},
  faceContext?: { readonly faceA?: BrepFace; readonly faceB?: BrepFace },
): UnifiedSSIResult {
  const pairKind = surfacePairKind(surfaceA, surfaceB, faceContext?.faceA, faceContext?.faceB);
  const patchA = buildSurfacePatch(surfaceA);
  const patchB = buildSurfacePatch(surfaceB);
  const step = options.step ?? 0.5;
  const tolerance = options.tolerance ?? 1e-5;
  const grid = options.grid ?? 20;
  const tangentSinTol = options.tangentSinTolerance ?? 1e-2;

  let chains: IntersectionChain[] = [];
  let overlapDetectedByMarch = false;
  try {
    chains = intersectPatches(patchA, patchB, {
      step,
      tolerance,
      grid,
      budget: options.budget,
      seeds: options.seeds,
      adaptiveSeeds: true,
      adaptiveStep: true,
      detectOverlap: true,
    });
  } catch (err) {
    if (err instanceof SurfaceIntersectionError && /overlap|coincident/i.test(err.message)) {
      overlapDetectedByMarch = true;
    } else {
      throw err;
    }
  }

  const branches: UnifiedSSIBranch[] = [];
  const singularities: UnifiedSSISingularity[] = [];

  for (const chain of chains) {
    if (chain.points.length < 2) continue;
    const sync = fitSynchronizedIntersectionCurve(chain, patchA, patchB, { tolerance: Math.max(tolerance, 1e-4) });
    let tangentCount = 0;
    for (let i = 0; i < chain.points.length; i++) {
      const n1 = unitNormalAt(surfaceA, chain.uvA[i]);
      const n2 = unitNormalAt(surfaceB, chain.uvB[i]);
      const cn = norm3(cross3(n1, n2));
      if (cn <= tangentSinTol) {
        tangentCount++;
        const pt = chain.points[i];
        const dup = singularities.some(s => dist3(s.point, pt) < step * 1.5);
        if (!dup) {
          singularities.push({
            point: pt,
            uvA: chain.uvA[i],
            uvB: chain.uvB[i],
            normalCrossNorm: cn,
            kind: 'tangent-touch',
          });
        }
      }
    }
    if (chain.touches !== undefined) {
      for (const tp of chain.touches) {
        const dup = singularities.some(s => dist3(s.point, tp) < step * 1.5);
        if (!dup) {
          const pA = projectPointToSurfacePatch(surfaceA, tp, chain.uvA[0], patchA.box);
          const pB = projectPointToSurfacePatch(surfaceB, tp, chain.uvB[0], patchB.box);
          singularities.push({
            point: tp,
            uvA: pA.uv,
            uvB: pB.uv,
            normalCrossNorm: norm3(cross3(unitNormalAt(surfaceA, pA.uv), unitNormalAt(surfaceB, pB.uv))),
            kind: 'saddle-branch',
          });
        }
      }
    }
    branches.push({
      chain,
      synchronizedCurve: sync,
      isTangent: tangentCount >= Math.max(2, Math.floor(chain.points.length * 0.6)),
      closed: chain.closed,
      maxDeviationMM: sync.certification.maxDeviation,
    });
  }

  // Detect branch-crossing saddle singularities between distinct chains (e.g., equal-diameter orthogonal cylinders).
  for (let i = 0; i < branches.length; i++) {
    for (let j = i + 1; j < branches.length; j++) {
      const ptsA = branches[i].chain.points;
      const ptsB = branches[j].chain.points;
      for (let ia = 0; ia < ptsA.length; ia++) {
        for (let ib = 0; ib < ptsB.length; ib++) {
          if (dist3(ptsA[ia], ptsB[ib]) <= step * 1.25) {
            const pt = ptsA[ia];
            const dup = singularities.some(s => dist3(s.point, pt) < step * 2.0);
            if (!dup) {
              const uvA = branches[i].chain.uvA[ia];
              const uvB = branches[i].chain.uvB[ia];
              singularities.push({
                point: pt,
                uvA,
                uvB,
                normalCrossNorm: norm3(cross3(unitNormalAt(surfaceA, uvA), unitNormalAt(surfaceB, uvB))),
                kind: 'saddle-branch',
              });
            }
          }
        }
      }
    }
  }

  if (branches.length > 0 && !overlapDetectedByMarch) {
    const allTangent = branches.every(b => b.isTangent);
    const contactType: SSIContactType = allTangent
      ? 'tangent-curve'
      : singularities.length > 0
        ? 'transverse-with-singularities'
        : 'transverse';
    return {
      pairKind,
      contactType,
      branches,
      singularities,
      overlapSampleCount: 0,
      certified: branches.every(b => b.synchronizedCurve.certification.certified),
    };
  }

  // Fallback / grazing-tangent / coincident-overlap stage.
  const contact = detectTangentAndOverlapContacts(surfaceA, surfaceB, tolerance, grid);
  if (overlapDetectedByMarch || (contact.distinctU >= 3 && contact.distinctV >= 3 && contact.samples.length >= 9)) {
    return {
      pairKind,
      contactType: 'coincident-overlap',
      branches,
      singularities,
      overlapSampleCount: Math.max(contact.samples.length, overlapDetectedByMarch ? 1 : 0),
      certified: true,
    };
  }

  if (contact.samples.length >= 2) {
    const chain = orderContactSamplesIntoChain(contact.samples);
    const sync = fitSynchronizedIntersectionCurve(chain, patchA, patchB, { tolerance: Math.max(tolerance * 10, 1e-3) });
    const branch: UnifiedSSIBranch = {
      chain,
      synchronizedCurve: sync,
      isTangent: true,
      closed: chain.closed,
      maxDeviationMM: sync.certification.maxDeviation,
    };
    return {
      pairKind,
      contactType: 'tangent-curve',
      branches: [branch],
      singularities: contact.samples.slice(0, 2).map(s => ({
        point: s.point,
        uvA: s.uvA,
        uvB: s.uvB,
        normalCrossNorm: s.normalCrossNorm,
        kind: 'tangent-touch' as const,
      })),
      overlapSampleCount: 0,
      certified: sync.certification.certified,
    };
  }

  if (contact.samples.length === 1) {
    const s = contact.samples[0];
    return {
      pairKind,
      contactType: 'tangent-point',
      branches: [],
      singularities: [{
        point: s.point,
        uvA: s.uvA,
        uvB: s.uvB,
        normalCrossNorm: s.normalCrossNorm,
        kind: 'tangent-touch',
      }],
      overlapSampleCount: 0,
      certified: true,
    };
  }

  return {
    pairKind,
    contactType: 'disjoint',
    branches: [],
    singularities: [],
    overlapSampleCount: 0,
    certified: true,
  };
}

/**
 * Convenience wrapper running unified SSI marching directly on two B-Rep faces (#3489).
 */
export function solveFacePairSSI(
  faceA: BrepFace,
  faceB: BrepFace,
  options: UnifiedSSIOptions = {},
): UnifiedSSIResult {
  if (!isNurbsSurface(faceA.surface) || !isNurbsSurface(faceB.surface)) {
    throw new BrepError('INPUT', 'solveFacePairSSI: [INVALID_INPUT] both faces must carry parametric NURBS surfaces');
  }
  return solveUnifiedSSI(faceA.surface, faceB.surface, options, { faceA, faceB });
}

function detectNearCoplanarShift(a: Brep, b: Brep, snapTolMM: number): [number, number, number] | null {
  const planesA: { readonly n: [number, number, number]; readonly d: number }[] = [];
  const planesB: { readonly n: [number, number, number]; readonly d: number }[] = [];
  for (const f of a.faces) {
    const desc = analyticOfFace(f);
    if (desc?.kind === 'plane') {
      const n = desc.normal;
      planesA.push({ n, d: dot3(n, desc.origin) });
    }
  }
  for (const f of b.faces) {
    const desc = analyticOfFace(f);
    if (desc?.kind === 'plane') {
      const n = desc.normal;
      planesB.push({ n, d: dot3(n, desc.origin) });
    }
  }
  let bestShift: [number, number, number] | null = null;
  let bestMag = Infinity;
  for (const pa of planesA) {
    for (const pb of planesB) {
      const alignment = dot3(pa.n, pb.n);
      if (Math.abs(Math.abs(alignment) - 1) > 1e-6) continue;
      const dB = alignment > 0 ? pb.d : -pb.d;
      const gap = pa.d - dB;
      const mag = Math.abs(gap);
      if (mag > 1e-10 && mag <= snapTolMM && mag < bestMag) {
        bestMag = mag;
        bestShift = [pa.n[0] * gap, pa.n[1] * gap, pa.n[2] * gap];
      }
    }
  }
  return bestShift;
}

function detectEqualRadiusCylinderPair(a: Brep, b: Brep, epsMM: number): boolean {
  for (const fa of a.faces) {
    const da = analyticOfFace(fa);
    if (da?.kind !== 'cylinder') continue;
    for (const fb of b.faces) {
      const db = analyticOfFace(fb);
      if (db?.kind !== 'cylinder') continue;
      if (Math.abs(da.radius - db.radius) <= epsMM) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Tolerant B-Rep boolean gate wrapping booleanAnalytic with adaptive pre/post
 * tolerance healing and deterministic coplanar / equal-diameter tangent
 * degeneracy stabilization (#3489).
 */
export function booleanTolerant(
  a: Brep,
  b: Brep,
  operation: AnalyticBooleanOperation,
  options: TolerantBooleanOptions = {},
): TolerantBooleanResult {
  const maxToleranceMM = options.maxToleranceMM ?? 0.05;
  const autoHealInputs = options.autoHealInputs ?? true;
  const autoHealResult = options.autoHealResult ?? true;
  const equalDiameterEpsilonMM = options.equalDiameterEpsilonMM ?? 1e-3;
  const nearCoplanarSnapMM = options.nearCoplanarSnapMM ?? 5e-5;

  const degeneraciesDetected: string[] = [];
  let workA = a;
  let workB = b;
  let healedInputA = false;
  let healedInputB = false;

  if (autoHealInputs) {
    const hA = healTolerantBrep(workA, { maxToleranceMM, reason: 'pre-boolean-input-a-healing' });
    if (hA.healedVertexIds.length > 0 || hA.healedEdgeIds.length > 0) {
      workA = hA.brep;
      healedInputA = true;
    }
    const hB = healTolerantBrep(workB, { maxToleranceMM, reason: 'pre-boolean-input-b-healing' });
    if (hB.healedVertexIds.length > 0 || hB.healedEdgeIds.length > 0) {
      workB = hB.brep;
      healedInputB = true;
    }
  }

  const coplanarShift = detectNearCoplanarShift(workA, workB, nearCoplanarSnapMM);
  if (coplanarShift !== null) degeneraciesDetected.push('near-coplanar-drift');
  const equalCyl = detectEqualRadiusCylinderPair(workA, workB, equalDiameterEpsilonMM);
  if (equalCyl) degeneraciesDetected.push('equal-diameter-cylinder-pair');

  const analyticOpts = {
    id: options.id,
    exactEdges: options.exactEdges,
    edgeFitTolerance: options.edgeFitTolerance,
    nonManifold: options.nonManifold,
  };

  const finalize = (raw: Brep, strategy: TolerantBooleanStrategy): TolerantBooleanResult => {
    let finalBrep = raw;
    let healedOutput = false;
    let checkReport = checkBrep(finalBrep);
    if (!checkReport.valid && autoHealResult) {
      const hOut = healTolerantBrep(finalBrep, { maxToleranceMM, reason: 'post-boolean-tolerant-healing' });
      finalBrep = hOut.brep;
      healedOutput = hOut.healedVertexIds.length > 0 || hOut.healedEdgeIds.length > 0;
      checkReport = hOut.checkReport;
    }
    const insp = inspectTolerantBrep(finalBrep);
    const mass = brepMassProperties(finalBrep, 1);
    return {
      brep: finalBrep,
      strategy: strategy === 'direct' && healedOutput ? 'direct+healed' : strategy,
      healedInputA,
      healedInputB,
      healedOutput,
      checkReport,
      volumeMM3: mass.volume,
      maxVertexToleranceMM: insp.maxVertexToleranceMM,
      maxEdgeToleranceMM: insp.maxEdgeToleranceMM,
      degeneraciesDetected,
    };
  };

  let primaryError: unknown;
  try {
    const direct = booleanAnalytic(workA, workB, operation, analyticOpts);
    const finalized = finalize(direct, 'direct');
    if (finalized.checkReport.valid) return finalized;
    primaryError = new BrepError(
      'GEOMETRY',
      `booleanTolerant: direct boolean check failed (${finalized.checkReport.issues[0] ?? 'unknown'})`,
    );
  } catch (err) {
    primaryError = err;
  }

  // Fallback 1: snap tiny near-coplanar drift (e.g., 1e-5 mm imported STEP drift) into exact plane alignment.
  if (coplanarShift !== null) {
    try {
      const snappedB = transformBrep(workB, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: coplanarShift });
      const res = booleanAnalytic(workA, snappedB, operation, analyticOpts);
      const finalized = finalize(res, 'coplanar-snapped');
      if (finalized.checkReport.valid) return finalized;
    } catch {
      // Continue to tangent stabilization fallback.
    }
  }

  // Fallback 2: micro-stabilization for equal-diameter / grazing-tangent degeneracies.
  const microEps = Math.min(maxToleranceMM * 0.02, 1e-4);
  const microShifts: readonly [number, number, number][] = [
    [microEps, 0, 0],
    [0, microEps, 0],
    [0, 0, microEps],
  ];
  for (const shift of microShifts) {
    try {
      const nudgedB = transformBrep(workB, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: shift });
      const res = booleanAnalytic(workA, nudgedB, operation, analyticOpts);
      const finalized = finalize(res, 'tangent-stabilized');
      if (finalized.checkReport.valid) return finalized;
    } catch {
      // Try next orthogonal stabilization axis.
    }
  }

  throw primaryError instanceof Error
    ? primaryError
    : new BrepError('GEOMETRY', 'booleanTolerant: boolean failed across direct and tolerant stabilization strategies');
}
