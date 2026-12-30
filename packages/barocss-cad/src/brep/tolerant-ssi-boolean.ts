/**
 * Tolerant B-Rep adaptive tolerance healing, unified NURBS×NURBS / NURBS×Analytic
 * surface-surface intersection (SSI) marching with singularity & tangent-contact
 * extraction, and tolerant boolean orchestration (#3489).
 */
import type { Curve, Point, Surface, XY } from '../types.js';
import type { ToleranceGrowthRecord } from '../exact-proof/certified-predicates.js';
import { evaluateCurve, evaluateSurface, surfaceD1Into, surfaceEvaluatorInto } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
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
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepVertex,
} from './brep-core.js';
import { analyticOfFace, pointOnAnalyticSurfaceDist, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import {
  booleanAnalytic,
  type AnalyticBooleanOperation,
  type NonManifoldMode,
} from './analytic-boolean.js';
import { transformBrep } from './brep-transform.js';
import { brepMassProperties } from './solid-mass.js';
import { indexById } from '../core/kernel-ssot-utils.js';
import { dist, dot, div3, solveDenseLinear } from '../core/vec3.js';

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
  return dist(a, b);
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return dot(a, b);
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
  return div3(n, len);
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
  const evalInto = surfaceEvaluatorInto(surface);
  const d1Into = surfaceD1Into(surface);
  const ptBuf = new Float64Array(3);
  const clampU = (u: number): number => (u < lo[0] ? lo[0] : u > hi[0] ? hi[0] : u);
  const clampV = (v: number): number => (v < lo[1] ? lo[1] : v > hi[1] ? hi[1] : v);
  const patch: Patch & { readonly d1: (p: XY, out: Float64Array | number[]) => boolean } = {
    box,
    at: (p: XY): Point => {
      evalInto(clampU(p[0]), clampV(p[1]), ptBuf);
      return [ptBuf[0], ptBuf[1], ptBuf[2]];
    },
    d1: (p: XY, out: Float64Array | number[]): boolean => {
      const cu = clampU(p[0]), cv = clampV(p[1]);
      if (d1Into(cu, cv, out)) return true;
      const r = safeSurfaceD1(surface, cu, cv);
      out[0] = r.point[0]; out[1] = r.point[1]; out[2] = r.point[2];
      out[3] = r.du[0]; out[4] = r.du[1]; out[5] = r.du[2];
      out[6] = r.dv[0]; out[7] = r.dv[1]; out[8] = r.dv[2];
      return true;
    },
  };
  return patch;
}

function planarDescriptorFromNurbs(surface: Surface): AnalyticSurfaceDescriptor | null {
  if (surface.degreeU !== 1 || surface.degreeV !== 1) return null;
  const rows = surface.controlPoints;
  if (rows.length < 2 || rows[0].length < 2) return null;
  const p00 = rows[0][0];
  const p10 = rows[rows.length - 1][0];
  const p01 = rows[0][rows[0].length - 1];
  const ux = p10[0] - p00[0], uy = p10[1] - p00[1], uz = p10[2] - p00[2];
  const vx = p01[0] - p00[0], vy = p01[1] - p00[1], vz = p01[2] - p00[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz);
  if (!(nl > 1e-12)) return null;
  const normal: Point = [nx / nl, ny / nl, nz / nl];
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < rows[i].length; j++) {
      const p = rows[i][j];
      const d = Math.abs((p[0] - p00[0]) * normal[0] + (p[1] - p00[1]) * normal[1] + (p[2] - p00[2]) * normal[2]);
      if (d > 1e-7) return null;
    }
  }
  return { kind: 'plane', origin: p00, normal };
}

function measureBrepGaps(brep: Brep, samples: number): {
  readonly vertexGaps: Map<string, number>;
  readonly edgeGaps: Map<string, number>;
  readonly edgeFullyMeasured: Map<string, boolean>;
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
  const edgeFullyMeasured = new Map<string, boolean>();
  for (const e of brep.edges) edgeFullyMeasured.set(e.id, true);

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
    const face = faceByLoop.get(co.loop);
    const edge = edgeById.get(co.edge);
    if (face === undefined || edge === undefined) continue;
    const [e0, e1] = curveDomain(edge.curve);
    if (co.pcurve != null && isNurbsSurface(face.surface)) {
      const [p0, p1] = curveDomain(co.pcurve);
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
      continue;
    }
    const analytic = analyticOfFace(face) ?? (isNurbsSurface(face.surface) ? planarDescriptorFromNurbs(face.surface) : null);
    if (analytic != null) {
      let maxGap = edgeGaps.get(edge.id) ?? 0;
      for (let i = 0; i < n; i++) {
        const frac = n === 1 ? 0.5 : i / (n - 1);
        const onEdge = evaluateCurve(edge.curve, e0 + (e1 - e0) * frac);
        const gap = pointOnAnalyticSurfaceDist(analytic, onEdge);
        if (gap > maxGap) maxGap = gap;
      }
      edgeGaps.set(edge.id, maxGap);
    } else {
      edgeFullyMeasured.set(edge.id, false);
    }
  }

  return { vertexGaps, edgeGaps, edgeFullyMeasured };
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
  const { vertexGaps, edgeGaps, edgeFullyMeasured } = measureBrepGaps(brep, samples);
  const minFloor = 1e-6;
  const healedVertexIds: string[] = [];
  const healedEdgeIds: string[] = [];
  const ledgerAdditions: ToleranceGrowthRecord[] = [];
  let tightened = false;

  const vViolationById = indexById(inspectionBefore.violatingVertices);
  const eViolationById = indexById(inspectionBefore.violatingEdges);

  const nextVertices = brep.vertices.map(v => {
    const viol = vViolationById.get(v.id);
    if (viol !== undefined) {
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
    }
    const measuredGap = vertexGaps.get(v.id) ?? 0;
    const tightTol = Math.max(minFloor, measuredGap * safetyFactor + 1e-12);
    if (v.tolerance > tightTol * (1 + 1e-9)) {
      healedVertexIds.push(v.id);
      tightened = true;
      return { ...v, tolerance: tightTol };
    }
    return v;
  });

  const nextEdges = brep.edges.map(e => {
    const viol = eViolationById.get(e.id);
    if (viol !== undefined) {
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
    }
    if (edgeFullyMeasured.get(e.id) === true) {
      const measuredGap = edgeGaps.get(e.id) ?? 0;
      const tightTol = Math.max(minFloor, measuredGap * safetyFactor + 1e-12);
      if (e.tolerance > tightTol * (1 + 1e-9)) {
        healedEdgeIds.push(e.id);
        tightened = true;
        return { ...e, tolerance: tightTol };
      }
    }
    return e;
  });

  const healedBrep: Brep = ledgerAdditions.length === 0 && !tightened
    ? brep
    : {
        ...brep,
        vertices: nextVertices,
        edges: nextEdges,
        ...(ledgerAdditions.length > 0 ? { toleranceLedger: [...(brep.toleranceLedger ?? []), ...ledgerAdditions] } : {}),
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
  readonly distance: number;
  readonly iu: number;
  readonly iv: number;
}

function solve3x3(
  a00: number, a01: number, a02: number,
  a10: number, a11: number, a12: number,
  a20: number, a21: number, a22: number,
  b0: number, b1: number, b2: number,
): [number, number, number] | null {
  return solveDenseLinear([[a00, a01, a02], [a10, a11, a12], [a20, a21, a22]], [b0, b1, b2], 1e-30) as [number, number, number] | null;
}

/**
 * Coupled 4-variable minimum-norm damped Newton refinement on r(u,v,s,t) = A(u,v) - B(s,t) = 0.
 * Solves (J J^T + lambda I) y = -r, dx = J^T y, which avoids the O(delta^3) stalling of
 * alternating projection near grazing tangent curves and 0D tangent points.
 */
function refineCoupledContact(
  surfaceA: Surface,
  surfaceB: Surface,
  seedA: XY,
  seedB: XY,
  boxA: readonly [XY, XY],
  boxB: readonly [XY, XY],
  maxIters: number,
): { readonly uvA: XY; readonly uvB: XY; readonly pointA: Point; readonly pointB: Point; readonly distance: number } {
  const clamp = (val: number, a: number, b: number): number => (val < a ? a : val > b ? b : val);
  let u = clamp(seedA[0], boxA[0][0], boxA[1][0]);
  let v = clamp(seedA[1], boxA[0][1], boxA[1][1]);
  let s = clamp(seedB[0], boxB[0][0], boxB[1][0]);
  let t = clamp(seedB[1], boxB[0][1], boxB[1][1]);
  const spanU = Math.max(boxA[1][0] - boxA[0][0], 1e-9);
  const spanV = Math.max(boxA[1][1] - boxA[0][1], 1e-9);
  const spanS = Math.max(boxB[1][0] - boxB[0][0], 1e-9);
  const spanT = Math.max(boxB[1][1] - boxB[0][1], 1e-9);

  for (let iter = 0; iter < maxIters; iter++) {
    const dA = safeSurfaceD1(surfaceA, u, v);
    const dB = safeSurfaceD1(surfaceB, s, t);
    const rx = dA.point[0] - dB.point[0];
    const ry = dA.point[1] - dB.point[1];
    const rz = dA.point[2] - dB.point[2];
    const curD2 = rx * rx + ry * ry + rz * rz;
    if (curD2 <= 1e-22) break;

    // Normalize columns by domain spans for scale-invariant step conditioning.
    const j00 = dA.du[0] * spanU; const j01 = dA.dv[0] * spanV; const j02 = -dB.du[0] * spanS; const j03 = -dB.dv[0] * spanT;
    const j10 = dA.du[1] * spanU; const j11 = dA.dv[1] * spanV; const j12 = -dB.du[1] * spanS; const j13 = -dB.dv[1] * spanT;
    const j20 = dA.du[2] * spanU; const j21 = dA.dv[2] * spanV; const j22 = -dB.du[2] * spanS; const j23 = -dB.dv[2] * spanT;

    const m00 = j00 * j00 + j01 * j01 + j02 * j02 + j03 * j03;
    const m01 = j00 * j10 + j01 * j11 + j02 * j12 + j03 * j13;
    const m02 = j00 * j20 + j01 * j21 + j02 * j22 + j03 * j23;
    const m11 = j10 * j10 + j11 * j11 + j12 * j12 + j13 * j13;
    const m12 = j10 * j20 + j11 * j21 + j12 * j22 + j13 * j23;
    const m22 = j20 * j20 + j21 * j21 + j22 * j22 + j23 * j23;
    const damp = Math.max(1e-12, 1e-9 * (m00 + m11 + m22));

    const y = solve3x3(
      m00 + damp, m01, m02,
      m01, m11 + damp, m12,
      m02, m12, m22 + damp,
      -rx, -ry, -rz,
    );
    if (y === null) break;

    const du = (j00 * y[0] + j10 * y[1] + j20 * y[2]) * spanU;
    const dv = (j01 * y[0] + j11 * y[1] + j21 * y[2]) * spanV;
    const ds = (j02 * y[0] + j12 * y[1] + j22 * y[2]) * spanS;
    const dt = (j03 * y[0] + j13 * y[1] + j23 * y[2]) * spanT;

    // Limit single normalized step to 0.25 of domain span so line search stays in local basin.
    const maxRel = Math.max(Math.abs(du) / spanU, Math.abs(dv) / spanV, Math.abs(ds) / spanS, Math.abs(dt) / spanT);
    let alpha = maxRel > 0.25 ? 0.25 / maxRel : 1;
    let accepted = false;
    for (let ls = 0; ls < 8; ls++) {
      const nu = clamp(u + alpha * du, boxA[0][0], boxA[1][0]);
      const nv = clamp(v + alpha * dv, boxA[0][1], boxA[1][1]);
      const ns = clamp(s + alpha * ds, boxB[0][0], boxB[1][0]);
      const nt = clamp(t + alpha * dt, boxB[0][1], boxB[1][1]);
      const candA = evaluateSurface(surfaceA, nu, nv);
      const candB = evaluateSurface(surfaceB, ns, nt);
      const nd2 = (candA[0] - candB[0]) ** 2 + (candA[1] - candB[1]) ** 2 + (candA[2] - candB[2]) ** 2;
      if (nd2 < curD2) {
        const moved = Math.hypot((nu - u) / spanU, (nv - v) / spanV, (ns - s) / spanS, (nt - t) / spanT);
        u = nu;
        v = nv;
        s = ns;
        t = nt;
        accepted = true;
        if (moved < 1e-10) iter = maxIters;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) break;
  }

  const pA = evaluateSurface(surfaceA, u, v);
  const pB = evaluateSurface(surfaceB, s, t);
  return { uvA: [u, v], uvB: [s, t], pointA: pA, pointB: pB, distance: dist3(pA, pB) };
}

function estimateGridStep(pts: readonly Point[], n: number): number {
  const stride = n + 1;
  const steps: number[] = [];
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const p = pts[i * stride + j];
      if (i < n) {
        const d = dist3(p, pts[(i + 1) * stride + j]);
        if (d > 1e-9) steps.push(d);
      }
      if (j < n) {
        const d = dist3(p, pts[i * stride + (j + 1)]);
        if (d > 1e-9) steps.push(d);
      }
    }
  }
  if (steps.length === 0) return 1e-2;
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)];
}

function detectTangentAndOverlapContacts(
  surfaceA: Surface,
  surfaceB: Surface,
  tol: number,
  grid: number,
  tangentSinTol: number,
): {
  readonly samples: ContactSample[];
  readonly overlapQuadCount: number;
  readonly characteristicStep: number;
} {
  const [loA, hiA] = surfaceDomain(surfaceA);
  const [loB, hiB] = surfaceDomain(surfaceB);
  const nA = Math.max(10, Math.min(24, grid));
  const nB = Math.max(10, Math.min(24, grid));
  const strideA = nA + 1;
  const strideB = nB + 1;

  const gridA: { readonly uv: XY; readonly pt: Point }[] = [];
  const ptsA: Point[] = [];
  for (let i = 0; i <= nA; i++) {
    const u = loA[0] + ((hiA[0] - loA[0]) * i) / nA;
    for (let j = 0; j <= nA; j++) {
      const v = loA[1] + ((hiA[1] - loA[1]) * j) / nA;
      const pt = evaluateSurface(surfaceA, u, v);
      gridA.push({ uv: [u, v], pt });
      ptsA.push(pt);
    }
  }

  const gridB: { readonly uv: XY; readonly pt: Point }[] = [];
  const ptsB: Point[] = [];
  for (let i = 0; i <= nB; i++) {
    const u = loB[0] + ((hiB[0] - loB[0]) * i) / nB;
    for (let j = 0; j <= nB; j++) {
      const v = loB[1] + ((hiB[1] - loB[1]) * j) / nB;
      const pt = evaluateSurface(surfaceB, u, v);
      gridB.push({ uv: [u, v], pt });
      ptsB.push(pt);
    }
  }

  const stepA = estimateGridStep(ptsA, nA);
  const stepB = estimateGridStep(ptsB, nB);
  const characteristicStep = Math.max(1e-4, Math.min(stepA, stepB));
  const hitTol = Math.max(tol * 2, 1e-4);
  const overlapTol = hitTol;

  const rawContacts: ContactSample[] = [];
  const distA = new Float64Array(strideA * strideA);
  const seedBForA: XY[] = new Array(strideA * strideA);
  const tangentHitA = new Uint8Array(strideA * strideA);

  for (let iu = 0; iu <= nA; iu++) {
    for (let iv = 0; iv <= nA; iv++) {
      const idx = iu * strideA + iv;
      const { uv, pt: pA } = gridA[idx];
      let bestSeed: XY = gridB[0].uv;
      let bestD2 = Infinity;
      for (let k = 0; k < gridB.length; k++) {
        const s = gridB[k];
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
      distA[idx] = proj.distance;
      seedBForA[idx] = proj.uv;
      if (proj.distance <= hitTol) {
        const n1 = unitNormalAt(surfaceA, uv);
        const n2 = unitNormalAt(surfaceB, proj.uv);
        const crossNorm = norm3(cross3(n1, n2));
        if (proj.distance <= overlapTol && crossNorm <= tangentSinTol) {
          tangentHitA[idx] = 1;
        }
        rawContacts.push({
          point: [
            0.5 * (pA[0] + proj.point[0]),
            0.5 * (pA[1] + proj.point[1]),
            0.5 * (pA[2] + proj.point[2]),
          ],
          uvA: uv,
          uvB: proj.uv,
          normalCrossNorm: crossNorm,
          distance: proj.distance,
          iu,
          iv,
        });
      }
    }
  }

  // True 2D patch overlap requires at least one 2x2 adjacent grid cell where all 4 corners
  // AND the interior cell midpoint are coincident with parallel normals.
  let overlapQuadCount = 0;
  for (let iu = 0; iu < nA; iu++) {
    for (let iv = 0; iv < nA; iv++) {
      const i00 = iu * strideA + iv;
      const i10 = (iu + 1) * strideA + iv;
      const i01 = iu * strideA + (iv + 1);
      const i11 = (iu + 1) * strideA + (iv + 1);
      if (tangentHitA[i00] && tangentHitA[i10] && tangentHitA[i01] && tangentHitA[i11]) {
        const uMid = loA[0] + ((hiA[0] - loA[0]) * (iu + 0.5)) / nA;
        const vMid = loA[1] + ((hiA[1] - loA[1]) * (iv + 0.5)) / nA;
        const pMid = evaluateSurface(surfaceA, uMid, vMid);
        const seedMid: XY = [
          0.25 * (seedBForA[i00][0] + seedBForA[i10][0] + seedBForA[i01][0] + seedBForA[i11][0]),
          0.25 * (seedBForA[i00][1] + seedBForA[i10][1] + seedBForA[i01][1] + seedBForA[i11][1]),
        ];
        const projMid = projectPointToSurfacePatch(surfaceB, pMid, seedMid, [loB, hiB]);
        if (projMid.distance <= overlapTol) {
          const cnMid = norm3(cross3(unitNormalAt(surfaceA, [uMid, vMid]), unitNormalAt(surfaceB, projMid.uv)));
          if (cnMid <= tangentSinTol) {
            overlapQuadCount++;
          }
        }
      }
    }
  }

  // Symmetric B -> A grid scan catches sub-patch 2D overlap (small B on large A) and
  // curves aligned with B's UV parameterization (e.g., plane vs torus).
  const distB = new Float64Array(strideB * strideB);
  const seedAForB: XY[] = new Array(strideB * strideB);
  const tangentHitB = new Uint8Array(strideB * strideB);

  if (overlapQuadCount === 0) {
    for (let iu = 0; iu <= nB; iu++) {
      for (let iv = 0; iv <= nB; iv++) {
        const idx = iu * strideB + iv;
        const { uv, pt: pB } = gridB[idx];
        let bestSeed: XY = gridA[0].uv;
        let bestD2 = Infinity;
        for (let k = 0; k < gridA.length; k++) {
          const s = gridA[k];
          const dx = pB[0] - s.pt[0];
          const dy = pB[1] - s.pt[1];
          const dz = pB[2] - s.pt[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestSeed = s.uv;
          }
        }
        const proj = projectPointToSurfacePatch(surfaceA, pB, bestSeed, [loA, hiA]);
        distB[idx] = proj.distance;
        seedAForB[idx] = proj.uv;
        if (proj.distance <= hitTol) {
          const n1 = unitNormalAt(surfaceA, proj.uv);
          const n2 = unitNormalAt(surfaceB, uv);
          const crossNorm = norm3(cross3(n1, n2));
          if (proj.distance <= overlapTol && crossNorm <= tangentSinTol) {
            tangentHitB[idx] = 1;
          }
          rawContacts.push({
            point: [
              0.5 * (proj.point[0] + pB[0]),
              0.5 * (proj.point[1] + pB[1]),
              0.5 * (proj.point[2] + pB[2]),
            ],
            uvA: proj.uv,
            uvB: uv,
            normalCrossNorm: crossNorm,
            distance: proj.distance,
            iu,
            iv,
          });
        }
      }
    }

    for (let iu = 0; iu < nB; iu++) {
      for (let iv = 0; iv < nB; iv++) {
        const i00 = iu * strideB + iv;
        const i10 = (iu + 1) * strideB + iv;
        const i01 = iu * strideB + (iv + 1);
        const i11 = (iu + 1) * strideB + (iv + 1);
        if (tangentHitB[i00] && tangentHitB[i10] && tangentHitB[i01] && tangentHitB[i11]) {
          const uMid = loB[0] + ((hiB[0] - loB[0]) * (iu + 0.5)) / nB;
          const vMid = loB[1] + ((hiB[1] - loB[1]) * (iv + 0.5)) / nB;
          const pMid = evaluateSurface(surfaceB, uMid, vMid);
          const seedMid: XY = [
            0.25 * (seedAForB[i00][0] + seedAForB[i10][0] + seedAForB[i01][0] + seedAForB[i11][0]),
            0.25 * (seedAForB[i00][1] + seedAForB[i10][1] + seedAForB[i01][1] + seedAForB[i11][1]),
          ];
          const projMid = projectPointToSurfacePatch(surfaceA, pMid, seedMid, [loA, hiA]);
          if (projMid.distance <= overlapTol) {
            const cnMid = norm3(cross3(unitNormalAt(surfaceA, projMid.uv), unitNormalAt(surfaceB, [uMid, vMid])));
            if (cnMid <= tangentSinTol) {
              overlapQuadCount++;
            }
          }
        }
      }
    }
  }

  if (overlapQuadCount >= 1) {
    return { samples: rawContacts, overlapQuadCount, characteristicStep };
  }

  // Refine 1D row/column local distance minima via alternating projection to capture
  // off-grid curves (e.g., circular/elliptical or skewed tangent curves) and off-grid points.
  const localCandLimit = Math.max(characteristicStep * 2.5, 1.0);
  const localCands: { readonly uvA: XY; readonly uvB: XY; readonly d: number }[] = [];
  for (let iu = 0; iu <= nA; iu++) {
    for (let iv = 0; iv <= nA; iv++) {
      const idx = iu * strideA + iv;
      const d = distA[idx];
      if (d <= hitTol || d > localCandLimit) continue;
      const minU = (iu === 0 || d <= distA[(iu - 1) * strideA + iv])
        && (iu === nA || d <= distA[(iu + 1) * strideA + iv]);
      const minV = (iv === 0 || d <= distA[iu * strideA + (iv - 1)])
        && (iv === nA || d <= distA[iu * strideA + (iv + 1)]);
      if (minU || minV) {
        localCands.push({ uvA: gridA[idx].uv, uvB: seedBForA[idx], d });
      }
    }
  }
  for (let iu = 0; iu <= nB; iu++) {
    for (let iv = 0; iv <= nB; iv++) {
      const idx = iu * strideB + iv;
      const d = distB[idx];
      if (d <= hitTol || d > localCandLimit) continue;
      const minU = (iu === 0 || d <= distB[(iu - 1) * strideB + iv])
        && (iu === nB || d <= distB[(iu + 1) * strideB + iv]);
      const minV = (iv === 0 || d <= distB[iu * strideB + (iv - 1)])
        && (iv === nB || d <= distB[iu * strideB + (iv + 1)]);
      if (minU || minV) {
        localCands.push({ uvA: seedAForB[idx], uvB: gridB[idx].uv, d });
      }
    }
  }
  localCands.sort((a, b) => a.d - b.d);
  const maxLocalRefinements = Math.min(localCands.length, 256);
  for (let k = 0; k < maxLocalRefinements; k++) {
    const c = localCands[k];
    const ref = refineCoupledContact(surfaceA, surfaceB, c.uvA, c.uvB, [loA, hiA], [loB, hiB], 20);
    if (ref.distance <= hitTol) {
      const n1 = unitNormalAt(surfaceA, ref.uvA);
      const n2 = unitNormalAt(surfaceB, ref.uvB);
      rawContacts.push({
        point: [
          0.5 * (ref.pointA[0] + ref.pointB[0]),
          0.5 * (ref.pointA[1] + ref.pointB[1]),
          0.5 * (ref.pointA[2] + ref.pointB[2]),
        ],
        uvA: ref.uvA,
        uvB: ref.uvB,
        normalCrossNorm: norm3(cross3(n1, n2)),
        distance: ref.distance,
        iu: 0,
        iv: 0,
      });
    }
  }

  // Fallback global closest-pair alternating projection for isolated off-grid 0D tangent points.
  if (rawContacts.length === 0) {
    let bestIdx = 0;
    let bestD = Infinity;
    for (let idx = 0; idx < distA.length; idx++) {
      if (distA[idx] < bestD) {
        bestD = distA[idx];
        bestIdx = idx;
      }
    }
    const ref = refineCoupledContact(
      surfaceA,
      surfaceB,
      gridA[bestIdx].uv,
      seedBForA[bestIdx],
      [loA, hiA],
      [loB, hiB],
      24,
    );
    if (ref.distance <= hitTol) {
      const n1 = unitNormalAt(surfaceA, ref.uvA);
      const n2 = unitNormalAt(surfaceB, ref.uvB);
      rawContacts.push({
        point: [
          0.5 * (ref.pointA[0] + ref.pointB[0]),
          0.5 * (ref.pointA[1] + ref.pointB[1]),
          0.5 * (ref.pointA[2] + ref.pointB[2]),
        ],
        uvA: ref.uvA,
        uvB: ref.uvB,
        normalCrossNorm: norm3(cross3(n1, n2)),
        distance: ref.distance,
        iu: 0,
        iv: 0,
      });
    }
  }

  // 27-neighbor spatial welding: sort by ascending residual so exact contact points win each cluster.
  rawContacts.sort((a, b) => a.distance - b.distance);
  const weldTol = Math.max(hitTol, Math.min(characteristicStep * 0.25, 0.5));
  const spatial = new SpatialVertexIndex27(weldTol);
  const welded: ContactSample[] = [];
  for (const s of rawContacts) {
    const prevSize = spatial.size;
    spatial.getOrInsertPoint(s.point);
    if (spatial.size > prevSize) {
      welded.push(s);
    }
  }

  return { samples: welded, overlapQuadCount: 0, characteristicStep };
}

function buildChainFromOrderedSamples(ordered: readonly ContactSample[], splitThreshold: number): IntersectionChain {
  const points = ordered.map(o => o.point);
  const uvA = ordered.map(o => o.uvA);
  const uvB = ordered.map(o => o.uvB);
  const n = points.length;
  let arcLength = 0;
  for (let i = 1; i < n; i++) arcLength += dist3(points[i - 1], points[i]);
  const closeDist = dist3(points[0], points[n - 1]);
  const closed = n >= 4 && closeDist <= splitThreshold && arcLength >= closeDist * 2.5;
  const tangents: Point[] = points.map((_pt, i) => {
    const prev = i === 0 ? (closed ? points[n - 1] : points[0]) : points[i - 1];
    const next = i === n - 1 ? (closed ? points[0] : points[n - 1]) : points[i + 1];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const dz = next[2] - prev[2];
    const len = Math.hypot(dx, dy, dz);
    return len > 1e-12 ? [dx / len, dy / len, dz / len] : [1, 0, 0];
  });
  return { points, tangents, closed, uvA, uvB };
}

function orderContactSamplesIntoChains(
  samples: readonly ContactSample[],
  characteristicStep: number,
): {
  readonly chains: readonly { readonly chain: IntersectionChain; readonly samples: readonly ContactSample[] }[];
  readonly singletons: readonly ContactSample[];
} {
  if (samples.length === 0) return { chains: [], singletons: [] };
  if (samples.length === 1) return { chains: [], singletons: [samples[0]] };

  const nnDist: number[] = new Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let best = Infinity;
    for (let j = 0; j < samples.length; j++) {
      if (i === j) continue;
      const d = dist3(samples[i].point, samples[j].point);
      if (d < best) best = d;
    }
    nnDist[i] = best;
  }

  let splitThreshold: number;
  if (samples.length >= 3) {
    const sortedNN = [...nnDist].sort((a, b) => a - b);
    const medianStep = sortedNN[Math.floor(sortedNN.length / 2)];
    splitThreshold = Math.min(
      Math.max(medianStep * 2.5, characteristicStep * 2.0, 1e-4),
      Math.max(characteristicStep * 4.0, 1e-3),
    );
  } else {
    splitThreshold = Math.max(characteristicStep * 2.5, 1e-3);
  }

  // Partition into connected components under `dist <= splitThreshold`.
  const visited = new Uint8Array(samples.length);
  const components: ContactSample[][] = [];
  for (let i = 0; i < samples.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const comp: ContactSample[] = [];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(samples[cur]);
      for (let j = 0; j < samples.length; j++) {
        if (visited[j]) continue;
        if (dist3(samples[cur].point, samples[j].point) <= splitThreshold) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }

  const chains: { readonly chain: IntersectionChain; readonly samples: readonly ContactSample[] }[] = [];
  const singletons: ContactSample[] = [];

  for (const comp of components) {
    if (comp.length === 1) {
      singletons.push(comp[0]);
      continue;
    }
    const remaining = [...comp];
    while (remaining.length > 0) {
      if (remaining.length === 1) {
        singletons.push(remaining.pop()!);
        break;
      }
      // Prefer a true topological endpoint (lowest neighbor degree within splitThreshold; tie-break farthest from centroid).
      const centroid: Point = [
        remaining.reduce((s, c) => s + c.point[0], 0) / remaining.length,
        remaining.reduce((s, c) => s + c.point[1], 0) / remaining.length,
        remaining.reduce((s, c) => s + c.point[2], 0) / remaining.length,
      ];
      let startIdx = 0;
      let bestDeg = Infinity;
      let bestCentDist = -1;
      for (let i = 0; i < remaining.length; i++) {
        let deg = 0;
        for (let j = 0; j < remaining.length; j++) {
          if (i !== j && dist3(remaining[i].point, remaining[j].point) <= splitThreshold) deg++;
        }
        const cd = dist3(remaining[i].point, centroid);
        if (deg < bestDeg || (deg === bestDeg && cd > bestCentDist)) {
          bestDeg = deg;
          bestCentDist = cd;
          startIdx = i;
        }
      }

      const ordered: ContactSample[] = [remaining.splice(startIdx, 1)[0]];
      while (remaining.length > 0) {
        const tail = ordered[ordered.length - 1];
        let nearTailIdx = -1;
        let nearTailD = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = dist3(tail.point, remaining[i].point);
          if (d <= splitThreshold && d < nearTailD) {
            nearTailD = d;
            nearTailIdx = i;
          }
        }
        if (nearTailIdx >= 0) {
          ordered.push(remaining.splice(nearTailIdx, 1)[0]);
          continue;
        }
        const head = ordered[0];
        let nearHeadIdx = -1;
        let nearHeadD = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = dist3(head.point, remaining[i].point);
          if (d <= splitThreshold && d < nearHeadD) {
            nearHeadD = d;
            nearHeadIdx = i;
          }
        }
        if (nearHeadIdx >= 0) {
          ordered.unshift(remaining.splice(nearHeadIdx, 1)[0]);
          continue;
        }
        break;
      }

      if (ordered.length === 1) {
        singletons.push(ordered[0]);
      } else {
        chains.push({
          chain: buildChainFromOrderedSamples(ordered, splitThreshold),
          samples: ordered,
        });
      }
    }
  }

  return { chains, singletons };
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
  if (!Number.isFinite(step) || step <= 0) {
    throw new BrepError('INPUT', `solveUnifiedSSI: [INVALID_INPUT] step must be positive finite (got ${step})`);
  }
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new BrepError('INPUT', `solveUnifiedSSI: [INVALID_INPUT] tolerance must be positive finite (got ${tolerance})`);
  }
  if (!Number.isFinite(grid) || grid < 2) {
    throw new BrepError('INPUT', `solveUnifiedSSI: [INVALID_INPUT] grid must be finite >= 2 (got ${grid})`);
  }
  if (!Number.isFinite(tangentSinTol) || tangentSinTol <= 0) {
    throw new BrepError('INPUT', `solveUnifiedSSI: [INVALID_INPUT] tangentSinTolerance must be positive finite (got ${tangentSinTol})`);
  }

  let chains: IntersectionChain[] = [];
  let marchFallbackTriggered = false;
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
    if (err instanceof SurfaceIntersectionError && /overlap|coincident|could not be traced/i.test(err.message)) {
      marchFallbackTriggered = true;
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

  if (branches.length > 0 && !marchFallbackTriggered) {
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
  // Always verify genuine 2D patch support (2x2 adjacent contact grid cells + verified cell center)
  // rather than trusting distinctU/distinctV counts or 3-point collinearity heuristics (which misclassify
  // 45-degree diagonal and circular 1D tangent curves as 2D coincident-overlap).
  const contact = detectTangentAndOverlapContacts(surfaceA, surfaceB, tolerance, grid, tangentSinTol);
  if (contact.overlapQuadCount >= 1) {
    return {
      pairKind,
      contactType: 'coincident-overlap',
      branches,
      singularities,
      overlapSampleCount: Math.max(contact.samples.length, contact.overlapQuadCount * 4),
      certified: true,
    };
  }

  const { chains: fallbackChains, singletons } = orderContactSamplesIntoChains(
    contact.samples,
    contact.characteristicStep,
  );

  if (fallbackChains.length > 0) {
    const fallbackBranches: UnifiedSSIBranch[] = [];
    const fallbackSingularities: UnifiedSSISingularity[] = [];
    for (const item of fallbackChains) {
      const sync = fitSynchronizedIntersectionCurve(item.chain, patchA, patchB, {
        tolerance: Math.max(tolerance * 10, 1e-3),
      });
      let tangentCount = 0;
      for (const s of item.samples) {
        if (s.normalCrossNorm <= tangentSinTol) {
          tangentCount++;
          const dup = fallbackSingularities.some(ex => dist3(ex.point, s.point) < step * 1.5);
          if (!dup) {
            fallbackSingularities.push({
              point: s.point,
              uvA: s.uvA,
              uvB: s.uvB,
              normalCrossNorm: s.normalCrossNorm,
              kind: 'tangent-touch',
            });
          }
        }
      }
      const isTangent = tangentCount >= Math.max(2, Math.floor(item.samples.length * 0.6));
      fallbackBranches.push({
        chain: item.chain,
        synchronizedCurve: sync,
        isTangent,
        closed: item.chain.closed,
        maxDeviationMM: sync.certification.maxDeviation,
      });
    }
    for (const s of singletons) {
      if (s.normalCrossNorm <= tangentSinTol) {
        const dup = fallbackSingularities.some(ex => dist3(ex.point, s.point) < step * 1.5);
        if (!dup) {
          fallbackSingularities.push({
            point: s.point,
            uvA: s.uvA,
            uvB: s.uvB,
            normalCrossNorm: s.normalCrossNorm,
            kind: 'tangent-touch',
          });
        }
      }
    }
    const allTangent = fallbackBranches.every(b => b.isTangent);
    const contactType: SSIContactType = allTangent
      ? 'tangent-curve'
      : fallbackSingularities.length > 0
        ? 'transverse-with-singularities'
        : 'transverse';
    return {
      pairKind,
      contactType,
      branches: fallbackBranches,
      singularities: fallbackSingularities,
      overlapSampleCount: 0,
      certified: fallbackBranches.every(b => b.synchronizedCurve.certification.certified),
    };
  }

  if (singletons.length > 0) {
    const tangentSingletons = singletons.filter(s => s.normalCrossNorm <= tangentSinTol);
    if (tangentSingletons.length > 0) {
      return {
        pairKind,
        contactType: 'tangent-point',
        branches: [],
        singularities: tangentSingletons.map(s => ({
          point: s.point,
          uvA: s.uvA,
          uvB: s.uvB,
          normalCrossNorm: s.normalCrossNorm,
          kind: 'tangent-touch' as const,
        })),
        overlapSampleCount: 0,
        certified: true,
      };
    }
    return {
      pairKind,
      contactType: 'transverse',
      branches: [],
      singularities: [],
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

interface BBox3 {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
}

function buildFaceBboxMap(brep: Brep): Map<string, BBox3> {
  const loopById = new Map<string, BrepLoop>();
  for (const l of brep.loops) loopById.set(l.id, l);
  const coedgeById = new Map<string, BrepCoedge>();
  for (const c of brep.coedges) coedgeById.set(c.id, c);
  const edgeById = new Map<string, BrepEdge>();
  for (const e of brep.edges) edgeById.set(e.id, e);
  const vertexById = new Map<string, BrepVertex>();
  for (const v of brep.vertices) vertexById.set(v.id, v);

  const out = new Map<string, BBox3>();
  for (const face of brep.faces) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const include = (p: Point) => {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    };
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const co = coedgeById.get(cid);
        if (!co) continue;
        const edge = edgeById.get(co.edge);
        if (!edge) continue;
        const v0 = vertexById.get(edge.vertices[0]);
        const v1 = vertexById.get(edge.vertices[1]);
        if (v0) include(v0.point);
        if (v1) include(v1.point);
        for (const cp of edge.curve.controlPoints) include(cp);
      }
    }
    if (Number.isFinite(minX)) {
      out.set(face.id, { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] });
    }
  }
  return out;
}

function bboxOverlaps3(a: BBox3, b: BBox3, tol: number): boolean {
  return (
    a.min[0] <= b.max[0] + tol && a.max[0] + tol >= b.min[0]
    && a.min[1] <= b.max[1] + tol && a.max[1] + tol >= b.min[1]
    && a.min[2] <= b.max[2] + tol && a.max[2] + tol >= b.min[2]
  );
}

function canScaleBrepAlongAxis(b: Brep, axis: readonly [number, number, number]): boolean {
  for (const f of b.faces) {
    const desc = analyticOfFace(f);
    if (!desc) return false;
    if (desc.kind === 'plane') continue;
    if (desc.kind === 'cylinder' || desc.kind === 'cone') {
      if (Math.abs(Math.abs(dot3(desc.axis, axis)) - 1) > 1e-6) return false;
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Computes an exact SO(3)-invariant affine snap map aligning near-coplanar planar faces of `b`
 * onto overlapping planar faces of `a` across up to 3 mutually orthogonal normal directions (#4942).
 * Handles both single-plane translation and dual-ended axial snap (eliminating paper-thin
 * residual micro-skins when both top and bottom faces drift within `snapTolMM`, or when one
 * end is flush and the opposing end drifts).
 */
function detectNearCoplanarAffineMap(
  a: Brep,
  b: Brep,
  snapTolMM: number,
  bboxA: ReadonlyMap<string, BBox3>,
  bboxB: ReadonlyMap<string, BBox3>,
): { readonly matrix: [number, number, number, number, number, number, number, number, number]; readonly offset: [number, number, number] } | null {
  if (snapTolMM <= 0) return null;
  const planesA: { readonly n: [number, number, number]; readonly d: number; readonly bbox: BBox3 }[] = [];
  const planesB: { readonly n: [number, number, number]; readonly d: number; readonly bbox: BBox3 }[] = [];
  for (const f of a.faces) {
    const desc = analyticOfFace(f);
    const box = bboxA.get(f.id);
    if (desc?.kind === 'plane' && box !== undefined) {
      planesA.push({ n: desc.normal, d: dot3(desc.normal, desc.origin), bbox: box });
    }
  }
  for (const f of b.faces) {
    const desc = analyticOfFace(f);
    const box = bboxB.get(f.id);
    if (desc?.kind === 'plane' && box !== undefined) {
      planesB.push({ n: desc.normal, d: dot3(desc.normal, desc.origin), bbox: box });
    }
  }

  interface AxisGroup {
    readonly axis: [number, number, number];
    readonly pairs: { readonly dA: number; readonly dB: number; readonly gap: number }[];
  }
  const groups: AxisGroup[] = [];
  for (const pa of planesA) {
    for (const pb of planesB) {
      const alignment = dot3(pa.n, pb.n);
      if (Math.abs(Math.abs(alignment) - 1) > 1e-6) continue;
      if (!bboxOverlaps3(pa.bbox, pb.bbox, snapTolMM)) continue;
      let grp = groups.find(g => Math.abs(Math.abs(dot3(g.axis, pa.n)) - 1) <= 1e-6);
      if (!grp) {
        grp = { axis: [pa.n[0], pa.n[1], pa.n[2]], pairs: [] };
        groups.push(grp);
      }
      const sA = dot3(grp.axis, pa.n) >= 0 ? 1 : -1;
      const sB = dot3(grp.axis, pb.n) >= 0 ? 1 : -1;
      const dA = sA * pa.d;
      const dB = sB * pb.d;
      const gap = dA - dB;
      if (Math.abs(gap) <= snapTolMM) {
        grp.pairs.push({ dA, dB, gap });
      }
    }
  }

  // Pick up to 3 mutually orthogonal axes that have at least one near-coplanar (non-zero) drift.
  const axisOps: { readonly axis: [number, number, number]; readonly s: number; readonly c: number }[] = [];
  for (const grp of groups) {
    if (axisOps.length >= 3) break;
    if (axisOps.some(op => Math.abs(dot3(op.axis, grp.axis)) > 1e-6)) continue;

    // Deduplicate plane pairs by distinct dB plane (within 2 * snapTolMM), keeping smallest |gap|.
    const distinct: { dA: number; dB: number; gap: number }[] = [];
    for (const pair of grp.pairs) {
      const existing = distinct.find(e => Math.abs(e.dB - pair.dB) <= snapTolMM * 2);
      if (!existing) {
        distinct.push({ ...pair });
      } else if (Math.abs(pair.gap) < Math.abs(existing.gap)) {
        existing.dA = pair.dA;
        existing.dB = pair.dB;
        existing.gap = pair.gap;
      }
    }
    const drifted = distinct.filter(e => Math.abs(e.gap) > 1e-10);
    if (drifted.length === 0) continue;

    if (distinct.length === 1) {
      // Single near-coplanar plane along this axis -> pure rigid 1D shift.
      axisOps.push({ axis: grp.axis, s: 1, c: distinct[0].gap });
      continue;
    }

    // Multiple distinct planes along this axis (e.g., dual-ended through-pocket micro-skin,
    // or one exact flush end + one drifted end).
    let lo = distinct[0];
    let hi = distinct[0];
    for (const e of distinct) {
      if (e.dB < lo.dB) lo = e;
      if (e.dB > hi.dB) hi = e;
    }
    const spanB = hi.dB - lo.dB;
    const spanA = hi.dA - lo.dA;
    // If all planes drifted by nearly the same amount, use pure rigid translation.
    if (Math.abs(hi.gap - lo.gap) <= 1e-10) {
      axisOps.push({ axis: grp.axis, s: 1, c: lo.gap });
      continue;
    }
    const s = spanB > 10 * snapTolMM && spanA > 10 * snapTolMM ? spanA / spanB : NaN;
    if (
      Number.isFinite(s)
      && Math.abs(s - 1) <= 1e-2
      && canScaleBrepAlongAxis(b, grp.axis)
    ) {
      const c = lo.dA - s * lo.dB;
      // Bound worst-case displacement across the full extent of `b` along `grp.axis` so axial
      // snapping of a thin flange never distorts distant geometry (e.g. a 100 mm shaft, #6280 R2).
      let bMin = Infinity;
      let bMax = -Infinity;
      for (let vi = 0; vi < b.vertices.length; vi++) {
        const proj = dot3(b.vertices[vi].point, grp.axis);
        if (proj < bMin) bMin = proj;
        if (proj > bMax) bMax = proj;
      }
      const maxGlobalDisp = Number.isFinite(bMin) && Number.isFinite(bMax)
        ? Math.max(Math.abs((s - 1) * bMin + c), Math.abs((s - 1) * bMax + c))
        : Infinity;
      const allImproved =
        maxGlobalDisp <= snapTolMM * 2
        && distinct.every(e => Math.abs((s * e.dB + c) - e.dA) <= Math.max(Math.abs(e.gap), 1e-9));
      if (allImproved) {
        axisOps.push({ axis: grp.axis, s, c });
        continue;
      }
    }
    // Fallback when axial scaling isn't allowed (e.g. non-axisymmetric curved faces):
    // only translate if no exact flush plane exists along this axis.
    const hasExactFlush = distinct.some(e => Math.abs(e.gap) <= 1e-10);
    if (!hasExactFlush) {
      let best = drifted[0];
      for (const e of drifted) {
        if (Math.abs(e.gap) < Math.abs(best.gap)) best = e;
      }
      axisOps.push({ axis: grp.axis, s: 1, c: best.gap });
    }
  }

  if (axisOps.length === 0) return null;

  // Compose orthogonal 1D affine maps: M = I + sum_k (s_k - 1) * (u_k ⊗ u_k), t = sum_k c_k * u_k.
  const matrix: [number, number, number, number, number, number, number, number, number] = [
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ];
  const offset: [number, number, number] = [0, 0, 0];
  for (const { axis: u, s, c } of axisOps) {
    const ds = s - 1;
    if (Math.abs(ds) > 0) {
      matrix[0] += ds * u[0] * u[0]; matrix[1] += ds * u[0] * u[1]; matrix[2] += ds * u[0] * u[2];
      matrix[3] += ds * u[1] * u[0]; matrix[4] += ds * u[1] * u[1]; matrix[5] += ds * u[1] * u[2];
      matrix[6] += ds * u[2] * u[0]; matrix[7] += ds * u[2] * u[1]; matrix[8] += ds * u[2] * u[2];
    }
    offset[0] += c * u[0];
    offset[1] += c * u[1];
    offset[2] += c * u[2];
  }
  return { matrix, offset };
}

function collectFlushPlanarNormals(
  a: Brep,
  b: Brep,
  flushTolMM: number,
  bboxA: ReadonlyMap<string, BBox3>,
  bboxB: ReadonlyMap<string, BBox3>,
): readonly [number, number, number][] {
  const normals: [number, number, number][] = [];
  const planesA: { readonly n: [number, number, number]; readonly d: number; readonly bbox: BBox3 }[] = [];
  for (const f of a.faces) {
    const desc = analyticOfFace(f);
    const box = bboxA.get(f.id);
    if (desc?.kind === 'plane' && box !== undefined) {
      planesA.push({ n: desc.normal, d: dot3(desc.normal, desc.origin), bbox: box });
    }
  }
  for (const f of b.faces) {
    const desc = analyticOfFace(f);
    const box = bboxB.get(f.id);
    if (desc?.kind !== 'plane' || box === undefined) continue;
    const dB0 = dot3(desc.normal, desc.origin);
    for (const pa of planesA) {
      const alignment = dot3(pa.n, desc.normal);
      if (Math.abs(Math.abs(alignment) - 1) > 1e-6) continue;
      if (!bboxOverlaps3(pa.bbox, box, Math.max(flushTolMM, 1e-4))) continue;
      const dB = alignment > 0 ? dB0 : -dB0;
      if (Math.abs(pa.d - dB) <= flushTolMM) {
        if (!normals.some(ex => Math.abs(Math.abs(dot3(ex, pa.n)) - 1) <= 1e-6)) {
          normals.push(pa.n);
        }
      }
    }
  }
  return normals;
}

function detectEqualRadiusCylinderPair(
  a: Brep,
  b: Brep,
  epsMM: number,
  bboxA: ReadonlyMap<string, BBox3>,
  bboxB: ReadonlyMap<string, BBox3>,
): boolean {
  const overlapTol = Math.max(epsMM, 1e-3);
  for (const fa of a.faces) {
    const da = analyticOfFace(fa);
    const ba = bboxA.get(fa.id);
    if (da?.kind !== 'cylinder' || ba === undefined) continue;
    for (const fb of b.faces) {
      const db = analyticOfFace(fb);
      const bb = bboxB.get(fb.id);
      if (db?.kind !== 'cylinder' || bb === undefined) continue;
      if (Math.abs(da.radius - db.radius) <= epsMM && bboxOverlaps3(ba, bb, overlapTol)) {
        return true;
      }
    }
  }
  return false;
}

function detectCurvedTangentDegeneracy(
  a: Brep,
  b: Brep,
  epsMM: number,
  bboxA: ReadonlyMap<string, BBox3>,
  bboxB: ReadonlyMap<string, BBox3>,
): boolean {
  const overlapTol = Math.max(epsMM, 1e-3);
  const isTangentPair = (
    da: NonNullable<ReturnType<typeof analyticOfFace>>,
    db: NonNullable<ReturnType<typeof analyticOfFace>>,
  ): boolean => {
    if (da.kind === 'cylinder' && db.kind === 'plane') {
      if (Math.abs(dot3(da.axis, db.normal)) <= 1e-4) {
        const diff: [number, number, number] = [
          da.origin[0] - db.origin[0],
          da.origin[1] - db.origin[1],
          da.origin[2] - db.origin[2],
        ];
        if (Math.abs(Math.abs(dot3(diff, db.normal)) - da.radius) <= epsMM) return true;
      }
    }
    if (da.kind === 'sphere' && db.kind === 'plane') {
      const diff: [number, number, number] = [
        da.center[0] - db.origin[0],
        da.center[1] - db.origin[1],
        da.center[2] - db.origin[2],
      ];
      if (Math.abs(Math.abs(dot3(diff, db.normal)) - da.radius) <= epsMM) return true;
    }
    if (da.kind === 'sphere' && db.kind === 'sphere') {
      const d = dist3(da.center, db.center);
      if (Math.abs(d - (da.radius + db.radius)) <= epsMM || Math.abs(d - Math.abs(da.radius - db.radius)) <= epsMM) {
        return true;
      }
    }
    if (da.kind === 'cylinder' && db.kind === 'cylinder') {
      const align = Math.abs(dot3(da.axis, db.axis));
      if (align >= 1 - 1e-4) {
        const diff: [number, number, number] = [
          db.origin[0] - da.origin[0],
          db.origin[1] - da.origin[1],
          db.origin[2] - da.origin[2],
        ];
        const proj = dot3(diff, da.axis);
        const perp = Math.hypot(
          diff[0] - proj * da.axis[0],
          diff[1] - proj * da.axis[1],
          diff[2] - proj * da.axis[2],
        );
        if (Math.abs(perp - (da.radius + db.radius)) <= epsMM || Math.abs(perp - Math.abs(da.radius - db.radius)) <= epsMM) {
          return true;
        }
      }
    }
    return false;
  };

  for (const fa of a.faces) {
    const da = analyticOfFace(fa);
    const ba = bboxA.get(fa.id);
    if (da == null || ba === undefined) continue;
    for (const fb of b.faces) {
      const db = analyticOfFace(fb);
      const bb = bboxB.get(fb.id);
      if (db == null || bb === undefined) continue;
      if (da.kind === 'plane' && db.kind === 'plane') continue;
      if (!bboxOverlaps3(ba, bb, overlapTol)) continue;
      if (isTangentPair(da, db) || isTangentPair(db, da)) return true;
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

  if (!Number.isFinite(maxToleranceMM) || maxToleranceMM <= 0) {
    throw new BrepError('INPUT', `booleanTolerant: [INVALID_INPUT] maxToleranceMM must be positive finite (got ${maxToleranceMM})`);
  }
  if (!Number.isFinite(equalDiameterEpsilonMM) || equalDiameterEpsilonMM < 0) {
    throw new BrepError('INPUT', `booleanTolerant: [INVALID_INPUT] equalDiameterEpsilonMM must be non-negative finite (got ${equalDiameterEpsilonMM})`);
  }
  if (!Number.isFinite(nearCoplanarSnapMM) || nearCoplanarSnapMM < 0) {
    throw new BrepError('INPUT', `booleanTolerant: [INVALID_INPUT] nearCoplanarSnapMM must be non-negative finite (got ${nearCoplanarSnapMM})`);
  }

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

  const bboxA = buildFaceBboxMap(workA);
  const bboxB = buildFaceBboxMap(workB);

  const coplanarMap = detectNearCoplanarAffineMap(workA, workB, nearCoplanarSnapMM, bboxA, bboxB);
  if (coplanarMap !== null) degeneraciesDetected.push('near-coplanar-drift');
  const equalCyl = detectEqualRadiusCylinderPair(workA, workB, equalDiameterEpsilonMM, bboxA, bboxB);
  if (equalCyl) degeneraciesDetected.push('equal-diameter-cylinder-pair');
  const curvedTangent = detectCurvedTangentDegeneracy(workA, workB, equalDiameterEpsilonMM, bboxA, bboxB);
  if (curvedTangent && !equalCyl) degeneraciesDetected.push('curved-tangent-degeneracy');
  const hasTangentDegeneracy = equalCyl || curvedTangent;

  const analyticOpts = {
    id: options.id,
    exactEdges: options.exactEdges,
    edgeFitTolerance: options.edgeFitTolerance,
    nonManifold: options.nonManifold,
  };

  const finalize = (raw: Brep, strategy: TolerantBooleanStrategy): TolerantBooleanResult => {
    let finalBrep = raw;
    let healedOutput = false;
    let checkReport = checkBrep(finalBrep, { strict: true });
    if (!checkReport.valid && autoHealResult) {
      const hOut = healTolerantBrep(finalBrep, { maxToleranceMM, reason: 'post-boolean-tolerant-healing' });
      finalBrep = hOut.brep;
      healedOutput = hOut.healedVertexIds.length > 0 || hOut.healedEdgeIds.length > 0;
      checkReport = checkBrep(finalBrep, { strict: true });
    }
    const insp = inspectTolerantBrep(finalBrep);
    const mass = finalBrep.faces.length > 0 ? brepMassProperties(finalBrep, 1) : { volume: 0 };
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

  // Proactive near-coplanar snap (#4333): when near-coplanar drift within nearCoplanarSnapMM is detected,
  // snap into exact plane alignment first so micro-slivers (which otherwise pass booleanAnalytic with
  // sliver faces & watertight T-junctions) are eliminated instead of returned silently via 'direct'.
  if (coplanarMap !== null) {
    try {
      const snappedB = transformBrep(workB, coplanarMap);
      const res = booleanAnalytic(workA, snappedB, operation, analyticOpts);
      const finalized = finalize(res, 'coplanar-snapped');
      if (finalized.checkReport.valid) return finalized;
    } catch (err) {
      if (err instanceof BrepError && err.code === 'INPUT') {
        throw err;
      }
      // Fall through to direct and tangent-stabilized strategies.
    }
  }

  let primaryError: unknown;
  try {
    const direct = booleanAnalytic(workA, workB, operation, analyticOpts);
    const finalized = finalize(direct, 'direct');
    if (finalized.checkReport.valid || (operation === 'intersection' && direct.faces.length === 0)) return finalized;
    primaryError = new BrepError(
      'GEOMETRY',
      `booleanTolerant: direct boolean check failed (${finalized.checkReport.issues[0] ?? 'unknown'})`,
    );
  } catch (err) {
    primaryError = err;
  }

  // Never swallow INPUT errors into geometric stabilization fallbacks.
  if (primaryError instanceof BrepError && primaryError.code === 'INPUT') {
    throw primaryError;
  }

  // Fallback 2: micro-stabilization strictly gated on detected tangent / equal-diameter degeneracy,
  // preserving existing flush planar contacts and verifying post-shift validity & volume bounds.
  if (hasTangentDegeneracy) {
    const flushNormals = collectFlushPlanarNormals(workA, workB, 1e-6, bboxA, bboxB);
    let volA = 0;
    let volB = 0;
    try { volA = brepMassProperties(workA, 1).volume; } catch { volA = 0; }
    try { volB = brepMassProperties(workB, 1).volume; } catch { volB = 0; }
    const volTol = Math.max(1e-2, (Math.abs(volA) + Math.abs(volB)) * 1e-3);

    const microEps = Math.min(maxToleranceMM * 0.02, 1e-4);
    const microShifts: readonly [number, number, number][] = [
      [microEps, 0, 0],
      [0, microEps, 0],
      [0, 0, microEps],
    ];
    for (const shift of microShifts) {
      // Never shift normal to an exact overlapping flush planar contact (prevents turning a flush through-cut into a membrane pocket).
      if (flushNormals.some(fn => Math.abs(dot3(shift, fn)) > 1e-12)) continue;
      try {
        const nudgedB = transformBrep(workB, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: shift });
        const res = booleanAnalytic(workA, nudgedB, operation, analyticOpts);
        const finalized = finalize(res, 'tangent-stabilized');
        if (!finalized.checkReport.valid) continue;
        if (!Number.isFinite(finalized.volumeMM3) || finalized.volumeMM3 <= 0) continue;
        if (operation === 'union' && volA > 0 && volB > 0) {
          if (finalized.volumeMM3 < Math.max(volA, volB) - volTol || finalized.volumeMM3 > volA + volB + volTol) continue;
        } else if (operation === 'difference' && volA > 0) {
          if (finalized.volumeMM3 > volA + volTol) continue;
        } else if (operation === 'intersection' && volA > 0 && volB > 0) {
          if (finalized.volumeMM3 > Math.min(volA, volB) + volTol) continue;
        }
        return finalized;
      } catch {
        // Try next orthogonal stabilization axis.
      }
    }
  }

  throw primaryError instanceof Error
    ? primaryError
    : new BrepError('GEOMETRY', 'booleanTolerant: boolean failed across direct and tolerant stabilization strategies');
}
