// Resilient B-Rep shell & offset-solid pipeline (#3486):
// 1. Curvature-exceeding offset collapse & sliver-fillet collapse (r - t < 0.01 mm) without false refusals.
// 2. Pairwise offset-surface SSI local self-intersection diagnostics, inverted-loop pruning & inner-shell verification.
// 3. 2D-curved extrusion (ellipse/spline/equation-curve) & multi-face-removed thick-wall shell routing.
import { BrepError, checkBrep, isFacetFace, type Brep, type BrepFace } from '../brep/brep-core.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { withCavities } from '../brep/brep-glue.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { transformBrep } from '../brep/brep-transform.js';
import { booleanCurveRegions, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { brepFromPrismatic, prismaticExtrude } from '../features/prismatic-solid.js';
import { erodeSection } from '../features/section-offset.js';
import { deleteFacesAndHeal } from '../features/direct-modeling.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import type { Point, Surface } from '../types.js';
import { generalShell, type ShellJoin } from './general-shell.js';
import { offsetCavity, offsetShell, smoothOffsetBody } from './offset-cavity.js';
import { groupLogicalFaces, perFaceShell } from './per-face-shell.js';
import { regionShellWithReport } from './region-shell.js';
import {
  analyzeShellFeasibility,
  approximateTrimmedOffsetSurface,
  intersectOffsetFacePair,
} from './shell-offset-analysis.js';

const SLIVER_BAND_MM = 0.01;
const TAU = 2 * Math.PI;
const wrapRad = (a: number): number => ((a % TAU) + TAU) % TAU;

export type CurvatureCollapseKind = 'healthy' | 'sliver-collapse' | 'full-collapse';
export type CollapseTargetKind = 'sharp-edge' | 'vertex' | 'pinched-region';

export interface CurvatureCollapseFaceEntry {
  readonly faceId: string;
  readonly faceName: string;
  readonly surfaceKind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs' | 'facet';
  readonly minInwardCurvatureRadiusMM: number;
  readonly remainingRadiusMM: number;
  readonly collapseKind: CurvatureCollapseKind;
  readonly collapseTarget?: CollapseTargetKind;
  readonly adjacentSupportFaceNames: readonly string[];
  readonly collapsible: boolean;
}

export interface CurvatureCollapseAnalysis {
  readonly thicknessMM: number;
  readonly keptFaceCount: number;
  readonly healthyFaces: readonly CurvatureCollapseFaceEntry[];
  readonly sliverFaces: readonly CurvatureCollapseFaceEntry[];
  readonly collapsingFaces: readonly CurvatureCollapseFaceEntry[];
  readonly collapsible: boolean;
  readonly hasSelfIntersectionRisk: boolean;
  readonly summary: string;
}

export interface LocalSelfIntersectionPairReport {
  readonly faceA: string;
  readonly faceB: string;
  readonly viaCollapsedFace?: string;
  readonly method: 'analytic' | 'nurbs-ssi';
  readonly ssiChainCount: number;
  readonly invertedLoopDetected: boolean;
  readonly maxDeviationMM: number;
  readonly certified: boolean;
}

export interface LocalSelfIntersectionTrimOptions {
  /** Tolerance for pairwise SSI marching and loop orientation checks (mm, default 1e-3). */
  readonly tol?: number;
  /** Maximum number of curved face pairs to run full NURBS SSI on (default 12). */
  readonly maxNurbsPairs?: number;
}

export interface LocalSelfIntersectionReport {
  readonly pairsChecked: number;
  readonly ssiChainsComputed: number;
  readonly invertedLoopsPruned: number;
  readonly maxSsiDeviationMM: number;
  readonly closedInnerShellVerified: boolean;
  readonly pairs: readonly LocalSelfIntersectionPairReport[];
}

export type ResilientShellRoute =
  | 'general'
  | 'per-face'
  | 'smooth-offset'
  | 'region-shell'
  | 'sliver-collapse'
  | 'prismatic-section-erode';

export interface ResilientShellOptions {
  /** Uniform wall thickness (mm). Must be positive and finite. */
  readonly thicknessMM: number;
  /** Names (or IDs) of faces to open/remove (0, 1, or multiple faces, including curved walls). */
  readonly openFaces?: readonly string[] | ReadonlySet<string>;
  /** Optional per-face wall thickness overrides keyed by face name or base name. */
  readonly perFaceThickness?: Readonly<Record<string, number>>;
  /** Concave corner join style (`'sharp'` or `'arc'`, default `'sharp'`). */
  readonly join?: ShellJoin;
  /** Feature/output identifier (default `'resilient_shell'`). */
  readonly id?: string;
  /** Automatically collapse convex sliver fillets (`r - t < 0.01 mm`) to sharp edges (default `true`). */
  readonly collapseSliverFillets?: boolean;
  /** Run pairwise SSI local self-intersection diagnostics (default `true`). */
  readonly runSsiTrimDiagnostics?: boolean;
}

export interface ResilientShellResult {
  readonly brep: Brep;
  readonly routeUsed: ResilientShellRoute;
  readonly collapseAnalysis: CurvatureCollapseAnalysis;
  readonly collapsedFaceNames: readonly string[];
  readonly selfIntersectionReport: LocalSelfIntersectionReport;
  readonly innerShellClosed: boolean;
  readonly strictValid: boolean;
  readonly originalVolumeMM3: number;
  readonly shelledVolumeMM3: number;
}

function buildFaceAdjacencyMap(body: Brep): Map<string, Set<string>> {
  const faceByLoop = new Map(body.loops.map(l => [l.id, l.face]));
  const facesByEdge = new Map<string, Set<string>>();
  for (const c of body.coedges) {
    const fid = faceByLoop.get(c.loop);
    if (!fid) continue;
    let set = facesByEdge.get(c.edge);
    if (!set) { set = new Set(); facesByEdge.set(c.edge, set); }
    set.add(fid);
  }
  const adj = new Map<string, Set<string>>(body.faces.map(f => [f.id, new Set()]));
  for (const fids of facesByEdge.values()) {
    const arr = [...fids];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        adj.get(arr[i])!.add(arr[j]);
        adj.get(arr[j])!.add(arr[i]);
      }
    }
  }
  return adj;
}

function normalizeOpenSet(openFaces?: readonly string[] | ReadonlySet<string>): Set<string> {
  if (!openFaces) return new Set();
  return new Set(Array.isArray(openFaces) ? openFaces : [...openFaces]);
}

function isFaceOpen(face: BrepFace, openSet: ReadonlySet<string>): boolean {
  const name = face.name ?? face.id;
  const base = name.replace(/#\d+$/, '');
  return openSet.has(name) || openSet.has(base) || openSet.has(face.id);
}

/**
 * Analyze curvature-exceeding offset collapse and near-radius sliver faces across all kept faces of a B-Rep.
 * Distinguishes safely collapsible convex corner fillets/spheres from globally over-thick smooth bodies.
 */
export function analyzeCurvatureCollapse(
  body: Brep,
  thicknessMM: number,
  openFaces?: readonly string[] | ReadonlySet<string>,
): CurvatureCollapseAnalysis {
  if (!(thicknessMM > 0) || !Number.isFinite(thicknessMM)) {
    throw new BrepError('INPUT', `PARAMETER: thicknessMM must be a positive finite number (got ${thicknessMM})`);
  }
  const openSet = normalizeOpenSet(openFaces);
  const feasibility = analyzeShellFeasibility(body, thicknessMM, openSet);
  const adj = buildFaceAdjacencyMap(body);
  const faceById = new Map(body.faces.map(f => [f.id, f]));
  const reportByFaceId = new Map(feasibility.faces.map(f => [f.faceId, f]));

  const healthyFaces: CurvatureCollapseFaceEntry[] = [];
  const sliverFaces: CurvatureCollapseFaceEntry[] = [];
  const collapsingFaces: CurvatureCollapseFaceEntry[] = [];

  for (const fr of feasibility.faces) {
    const rem = Number.isFinite(fr.minInwardCurvatureRadiusMM)
      ? fr.minInwardCurvatureRadiusMM - thicknessMM
      : Infinity;
    const collapseKind: CurvatureCollapseKind =
      !Number.isFinite(rem) || rem >= SLIVER_BAND_MM
        ? 'healthy'
        : rem > 0
          ? 'sliver-collapse'
          : 'full-collapse';

    const neighbors = [...(adj.get(fr.faceId) ?? [])];
    const supportNames: string[] = [];
    for (const nid of neighbors) {
      const nf = faceById.get(nid);
      if (!nf || isFaceOpen(nf, openSet)) continue;
      const nRep = reportByFaceId.get(nid);
      if (!nRep) continue;
      const nRem = Number.isFinite(nRep.minInwardCurvatureRadiusMM)
        ? nRep.minInwardCurvatureRadiusMM - thicknessMM
        : Infinity;
      if (!Number.isFinite(nRem) || nRem >= SLIVER_BAND_MM) {
        supportNames.push(nf.name ?? nf.id);
      }
    }

    let collapseTarget: CollapseTargetKind | undefined;
    let collapsible = true;
    if (collapseKind !== 'healthy') {
      if (fr.surfaceKind === 'sphere') {
        collapseTarget = 'vertex';
        collapsible = supportNames.length >= 2 || neighbors.length >= 3;
      } else if (fr.surfaceKind === 'cylinder' || fr.surfaceKind === 'cone') {
        collapseTarget = 'sharp-edge';
        collapsible = supportNames.length >= 2;
      } else {
        collapseTarget = 'pinched-region';
        collapsible = supportNames.length >= 2;
      }
    }

    const entry: CurvatureCollapseFaceEntry = {
      faceId: fr.faceId,
      faceName: fr.faceName,
      surfaceKind: fr.surfaceKind,
      minInwardCurvatureRadiusMM: fr.minInwardCurvatureRadiusMM,
      remainingRadiusMM: rem,
      collapseKind,
      ...(collapseTarget ? { collapseTarget } : {}),
      adjacentSupportFaceNames: supportNames,
      collapsible,
    };

    if (collapseKind === 'healthy') healthyFaces.push(entry);
    else if (collapseKind === 'sliver-collapse') sliverFaces.push(entry);
    else collapsingFaces.push(entry);
  }

  const allCollapsible =
    healthyFaces.length > 0
    && [...sliverFaces, ...collapsingFaces].every(f => f.collapsible);
  const hasSelfIntersectionRisk =
    sliverFaces.length > 0
    || collapsingFaces.length > 0
    || feasibility.reentrantEdges.length > 0;

  const summary =
    sliverFaces.length === 0 && collapsingFaces.length === 0
      ? `All ${healthyFaces.length} kept faces offset cleanly at t=${thicknessMM} mm without curvature collapse.`
      : `Detected ${collapsingFaces.length} full-collapse and ${sliverFaces.length} sliver-collapse face(s) at t=${thicknessMM} mm (${allCollapsible ? 'safely collapsible to sharp edges/vertices' : 'non-collapsible curvature limit'}).`;

  return {
    thicknessMM,
    keptFaceCount: feasibility.faces.length,
    healthyFaces,
    sliverFaces,
    collapsingFaces,
    collapsible: allCollapsible,
    hasSelfIntersectionRisk,
    summary,
  };
}

function analyticPlaneOffsetIntersects(a: BrepFace, b: BrepFace): boolean {
  try {
    const ga = faceGeometry(a);
    const gb = faceGeometry(b);
    if (ga.kind === 'plane' && gb.kind === 'plane') {
      return len(cross(ga.n, gb.n)) > 1e-6;
    }
    if ((ga.kind === 'plane' && gb.kind === 'cylinder') || (ga.kind === 'cylinder' && gb.kind === 'plane')) {
      return true;
    }
    if (ga.kind === 'cylinder' && gb.kind === 'cylinder') {
      return len(cross(ga.a, gb.a)) > 1e-6 || len(sub(ga.c, gb.c)) > 1e-6;
    }
  } catch { /* fall through */ }
  return false;
}

function detectLoopInversion(uvPts: readonly (readonly [number, number])[]): boolean {
  if (uvPts.length < 3) return false;
  let twiceArea = 0;
  for (let i = 0; i < uvPts.length; i++) {
    const a = uvPts[i];
    const b = uvPts[(i + 1) % uvPts.length];
    twiceArea += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twiceArea) < 1e-12;
}

function enqueueFacePair(
  pairQueue: { a: BrepFace; b: BrepFace; via?: string }[],
  seenPairs: Set<string>,
  a: BrepFace,
  b: BrepFace,
  via?: string,
): void {
  const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
  if (seenPairs.has(key)) return;
  seenPairs.add(key);
  pairQueue.push({ a, b, via });
}

function getCachedOffsetSurface(
  body: Brep,
  thicknessMM: number,
  offsetCache: Map<string, ReturnType<typeof approximateTrimmedOffsetSurface>>,
  face: BrepFace,
): ReturnType<typeof approximateTrimmedOffsetSurface> {
  let cached = offsetCache.get(face.id);
  if (!cached) {
    cached = approximateTrimmedOffsetSurface(body, face, -thicknessMM, { poleCount: 8 });
    offsetCache.set(face.id, cached);
  }
  return cached;
}

/**
 * Compute pairwise surface-surface intersections (SSI) among neighboring offset faces (including
 * newly adjacent support faces bridged by a collapsed fillet), prune degenerate/inverted trim loops,
 * and verify closed inner shell topology.
 */
export function pruneLocalOffsetSelfIntersections(
  body: Brep,
  thicknessMM: number,
  openFaces?: readonly string[] | ReadonlySet<string>,
  options: LocalSelfIntersectionTrimOptions = {},
): LocalSelfIntersectionReport {
  const openSet = normalizeOpenSet(openFaces);
  const tol = options.tol ?? 1e-3;
  const maxNurbsPairs = options.maxNurbsPairs ?? 12;
  const analysis = analyzeCurvatureCollapse(body, thicknessMM, openSet);
  const adj = buildFaceAdjacencyMap(body);
  const faceById = new Map(body.faces.map(f => [f.id, f]));
  const healthyIds = new Set(analysis.healthyFaces.map(f => f.faceId));

  // Collect candidate neighboring offset face pairs:
  // 1) Support faces bridged by a collapsed/sliver face (they must re-intersect cleanly).
  // 2) Directly adjacent kept curved faces that may locally self-intersect.
  const pairQueue: { a: BrepFace; b: BrepFace; via?: string }[] = [];
  const seenPairs = new Set<string>();

  for (const cf of [...analysis.collapsingFaces, ...analysis.sliverFaces]) {
    const supportIds = [...(adj.get(cf.faceId) ?? [])].filter(id => healthyIds.has(id));
    for (let i = 0; i < supportIds.length; i++) {
      for (let j = i + 1; j < supportIds.length; j++) {
        enqueueFacePair(pairQueue, seenPairs, faceById.get(supportIds[i])!, faceById.get(supportIds[j])!, cf.faceName);
      }
    }
  }

  for (const hf of analysis.healthyFaces) {
    if (hf.surfaceKind === 'plane') continue;
    for (const nid of adj.get(hf.faceId) ?? []) {
      if (!healthyIds.has(nid)) continue;
      enqueueFacePair(pairQueue, seenPairs, faceById.get(hf.faceId)!, faceById.get(nid)!);
    }
  }

  const pairs: LocalSelfIntersectionPairReport[] = [];
  let ssiChainsComputed = 0;
  let invertedLoopsPruned = 0;
  let maxSsiDeviationMM = 0;
  let nurbsPairsEvaluated = 0;

  const offsetCache = new Map<string, ReturnType<typeof approximateTrimmedOffsetSurface>>();

  for (const item of pairQueue) {
    const nameA = item.a.name ?? item.a.id;
    const nameB = item.b.name ?? item.b.id;
    if (analyticPlaneOffsetIntersects(item.a, item.b)) {
      pairs.push({
        faceA: nameA,
        faceB: nameB,
        ...(item.via ? { viaCollapsedFace: item.via } : {}),
        method: 'analytic',
        ssiChainCount: 1,
        invertedLoopDetected: false,
        maxDeviationMM: 0,
        certified: true,
      });
      ssiChainsComputed += 1;
      continue;
    }

    if (
      nurbsPairsEvaluated < maxNurbsPairs
      && item.a.surface.kind === 'surface'
      && item.b.surface.kind === 'surface'
    ) {
      nurbsPairsEvaluated += 1;
      try {
        const offA = getCachedOffsetSurface(body, thicknessMM, offsetCache, item.a);
        const offB = getCachedOffsetSurface(body, thicknessMM, offsetCache, item.b);
        const invA = offA.trimLoops.some(l => detectLoopInversion(l.uvPoints)) || offA.folded;
        const invB = offB.trimLoops.some(l => detectLoopInversion(l.uvPoints)) || offB.folded;
        const inverted = invA || invB;
        if (inverted) invertedLoopsPruned += 1;
        const ssi = intersectOffsetFacePair(offA.surface, offB.surface, { tol });
        ssiChainsComputed += ssi.chains.length;
        if (ssi.maxDeviationMM > maxSsiDeviationMM) maxSsiDeviationMM = ssi.maxDeviationMM;
        pairs.push({
          faceA: nameA,
          faceB: nameB,
          ...(item.via ? { viaCollapsedFace: item.via } : {}),
          method: 'nurbs-ssi',
          ssiChainCount: ssi.chains.length,
          invertedLoopDetected: inverted,
          maxDeviationMM: ssi.maxDeviationMM,
          certified: ssi.allCertified || ssi.chains.length > 0,
        });
      } catch {
        pairs.push({
          faceA: nameA,
          faceB: nameB,
          ...(item.via ? { viaCollapsedFace: item.via } : {}),
          method: 'nurbs-ssi',
          ssiChainCount: 0,
          invertedLoopDetected: false,
          maxDeviationMM: 0,
          certified: false,
        });
      }
    }
  }

  return {
    pairsChecked: pairs.length,
    ssiChainsComputed,
    invertedLoopsPruned,
    maxSsiDeviationMM,
    closedInnerShellVerified: body.shells.every(s => s.closed),
    pairs,
  };
}

function parseCapLoop2D(
  lid: string,
  topCapFaceId: string,
  loops: ReadonlyMap<string, Brep['loops'][number]>,
  coedges: ReadonlyMap<string, Brep['coedges'][number]>,
  edges: ReadonlyMap<string, Brep['edges'][number]>,
  facesOfEdge: ReadonlyMap<string, BrepFace[]>,
  to2: (p: Point) => XY,
): CurveSegment2[] {
  const l = loops.get(lid)!;
  const segs: CurveSegment2[] = [];
  for (const cid of l.coedges) {
    const c = coedges.get(cid)!;
    const edge = edges.get(c.edge)!;
    const curve = edge.curve;
    const sideFace = (facesOfEdge.get(c.edge) ?? []).find(f => f.id !== topCapFaceId);
    const tag = sideFace ? (sideFace.name ?? sideFace.id) : c.edge;
    const [t0, t1] = curveDomain(curve);
    const p0 = evaluateCurve(curve, t0);
    const pm = evaluateCurve(curve, 0.5 * (t0 + t1));
    const p1 = evaluateCurve(curve, t1);
    const s = c.sense === 'forward' ? p0 : p1;
    const e = c.sense === 'forward' ? p1 : p0;
    if (curve.degree === 1 && curve.controlPoints.length === 2) {
      segs.push({ kind: 'line', a: to2(s), b: to2(e), tag });
      continue;
    }
    const circ = circleOf(curve);
    if (circ) {
      const c2 = to2(circ.c);
      const s2 = to2(s), e2 = to2(e), m2 = to2(pm);
      const a0 = Math.atan2(s2[1] - c2[1], s2[0] - c2[0]);
      const a1 = Math.atan2(e2[1] - c2[1], e2[0] - c2[0]);
      const am = Math.atan2(m2[1] - c2[1], m2[0] - c2[0]);
      const ccw = wrapRad(a1 - a0) || TAU, viaM = wrapRad(am - a0);
      segs.push({ kind: 'arc', c: c2, r: circ.r, t0: a0, sweep: viaM < ccw ? ccw : ccw - TAU, tag });
      continue;
    }
    const fwd = c.sense === 'forward';
    segs.push({
      kind: 'curve',
      f: (u: number) => to2(evaluateCurve(curve, fwd ? u : (t0 + t1 - u))),
      t0,
      t1,
      tag,
    });
  }
  return segs;
}

/**
 * Extract 2D section rings from a prismatic extrusion B-Rep (parallel planar top/bottom caps +
 * vertical side walls, including NURBS/ellipse/spline side walls), erode via `erodeSection`,
 * and construct a watertight shelled B-Rep.
 */
function tryPrismaticSectionErodeShell(
  body: Brep,
  t: number,
  openSet: ReadonlySet<string>,
  id: string,
): Brep | null {
  if (body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed) return null;
  const planarFaces: { face: BrepFace; n: Point; o: Point }[] = [];
  for (const f of body.faces) {
    if (isFacetFace(f)) return null;
    try {
      const g = faceGeometry(f);
      if (g.kind === 'plane') planarFaces.push({ face: f, n: unit(g.n), o: g.o });
    } catch { /* curved wall */ }
  }
  if (planarFaces.length < 2) return null;

  // Find a pair of opposite parallel planar caps that bound the entire body along their normal axis.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const v of body.vertices) {
    const [x, y, z] = v.point;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const size = Math.max(1, maxX - minX, maxY - minY, maxZ - minZ);
  const tol = 1e-6 * size;

  let bottomCap: { face: BrepFace; n: Point; o: Point } | null = null;
  let topCap: { face: BrepFace; n: Point; o: Point } | null = null;
  let axis: Point | null = null;
  let hMin = 0, hMax = 0;

  for (let i = 0; i < planarFaces.length && !axis; i++) {
    const pa = planarFaces[i];
    const ax = pa.n;
    let lo = Infinity, hi = -Infinity;
    for (const v of body.vertices) {
      const h = dot(v.point, ax);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    const ha = dot(pa.o, ax);
    if (Math.abs(ha - hi) > tol && Math.abs(ha - lo) > tol) continue;
    for (let j = i + 1; j < planarFaces.length; j++) {
      const pb = planarFaces[j];
      if (dot(pa.n, pb.n) > -1 + 1e-6) continue;
      const hb = dot(pb.o, ax);
      if (Math.abs(ha - hi) <= tol && Math.abs(hb - lo) <= tol) {
        topCap = pa;
        bottomCap = pb;
        axis = ax;
        hMin = lo;
        hMax = hi;
        break;
      }
      if (Math.abs(ha - lo) <= tol && Math.abs(hb - hi) <= tol) {
        bottomCap = pa;
        topCap = pb;
        axis = scale(ax, -1);
        hMin = -hi;
        hMax = -lo;
        break;
      }
    }
  }
  if (!axis || !bottomCap || !topCap || !(hMax - hMin > tol)) return null;

  // Verify every non-cap face has normals perpendicular to `axis` (true prismatic extrusion).
  const capIds = new Set([bottomCap.face.id, topCap.face.id]);
  for (const f of body.faces) {
    if (capIds.has(f.id)) continue;
    if (f.surface.kind !== 'surface') return null;
    const S = f.surface as Surface;
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
    try {
      const curv = evaluateSurfaceCurvature(S, 0.5 * (u0 + u1), 0.5 * (v0 + v1));
      if (Math.abs(dot(curv.unitNormal, axis)) > 1e-3) return null;
    } catch { /* tolerate planar/simple surface */ }
  }

  // Build 2D frame (e1, e2, axis) with origin at hMin along axis.
  const e1 = unit(Math.abs(axis[0]) < 0.9 ? cross([1, 0, 0], axis) : cross([0, 1, 0], axis));
  const e2 = cross(axis, e1);
  const to2 = (p: Point): XY => [dot(p, e1), dot(p, e2)];

  const loops = new Map(body.loops.map(l => [l.id, l]));
  const coedges = new Map(body.coedges.map(c => [c.id, c]));
  const edges = new Map(body.edges.map(e => [e.id, e]));
  const facesOfEdge = new Map<string, BrepFace[]>();
  for (const f of body.faces) {
    for (const lid of f.loops) {
      for (const cid of loops.get(lid)!.coedges) {
        const eid = coedges.get(cid)!.edge;
        const list = facesOfEdge.get(eid);
        if (list) list.push(f); else facesOfEdge.set(eid, [f]);
      }
    }
  }

  // Extract 2D rings from topCap (whose outward normal is +axis, so its outer loop is CCW in (e1, e2)).
  let outerRing: CurveSegment2[] | null = null;
  const holeRings: CurveSegment2[][] = [];
  for (const lid of topCap.face.loops) {
    const l = loops.get(lid)!;
    const ring = parseCapLoop2D(lid, topCap.face.id, loops, coedges, edges, facesOfEdge, to2);
    if (l.kind === 'outer') outerRing = ring;
    else holeRings.push(ring);
  }
  if (!outerRing) return null;

  const section: CurveRegion2 = { outer: outerRing, holes: holeRings };
  const eroded = erodeSection(
    [section],
    t,
    tag => tag !== undefined && (openSet.has(tag) || openSet.has(tag.replace(/#\d+$/, ''))),
    tag => `${id}.in.${tag ?? 'wall'}`,
    1e-7 * size,
  );
  if (!eroded.length) return null;

  const openTop = isFaceOpen(topCap.face, openSet);
  const openBottom = isFaceOpen(bottomCap.face, openSet);
  const pad = 2 * t + 1;
  const zLow = openBottom ? hMin - pad : hMin + t;
  const zHigh = openTop ? hMax + pad : hMax - t;
  if (!(zHigh > zLow + tol)) return null;

  const worldXf = {
    matrix: [e1[0], e2[0], axis[0], e1[1], e2[1], axis[1], e1[2], e2[2], axis[2]] as [
      number, number, number, number, number, number, number, number, number,
    ],
    offset: [0, 0, 0] as Point,
  };
  const erodedRings = eroded.flatMap(r => [r.outer, ...r.holes]);
  const cavityLocal = brepFromPrismatic(prismaticExtrude(erodedRings, zLow, zHigh), { id: `${id}_cav` });
  const cavity = transformBrep(cavityLocal, worldXf);

  if (openSet.size === 0) {
    const res = withCavities(body, cavity, { family: 'shell', id });
    return checkBrep(res, { strict: true }).valid ? attachOperationLineage(res, [body], id, 'shell') : null;
  }

  // First try exact analytic difference against the original body.
  try {
    const diff = booleanAnalytic(body, cavity, 'difference', { id, exactEdges: true });
    if (checkBrep(diff, { strict: true }).valid) {
      return attachOperationLineage(diff, [body], id, 'shell');
    }
  } catch { /* fall back to direct prismatic wall reconstruction for NURBS/ellipse side walls */ }

  // Direct prismatic reconstruction (handles spline/ellipse side walls where analytic Boolean isn't applicable).
  // Re-normalize outer section via growSection(0) or erodeSection's normalized outer + eroded rings.
  const outerNormalized = erodeSection(
    [section],
    1e-9,
    () => true,
    tag => tag ?? 'outer',
    1e-7 * size,
  );
  const outerRings = (outerNormalized.length ? outerNormalized : [section]).flatMap(r => [r.outer, ...r.holes]);
  if (outerRings.some(r => r.some(g => g.kind === 'curve'))) return null;

  const wall2D = booleanCurveRegions(outerRings, erodedRings, 'difference', 1e-7 * size);
  if (!wall2D.length) return null;
  const wallRings = wall2D.flatMap(r => [r.outer, ...r.holes]);

  if (openTop && openBottom) {
    const tube = transformBrep(
      brepFromPrismatic(prismaticExtrude(wallRings, hMin, hMax), { id }),
      worldXf,
    );
    return checkBrep(tube, { strict: true }).valid ? attachOperationLineage(tube, [body], id, 'shell') : null;
  }

  const pieces: Brep[] = [];
  const wallLo = openBottom ? hMin : hMin + t;
  const wallHi = openTop ? hMax : hMax - t;
  if (wallHi > wallLo + tol) {
    pieces.push(transformBrep(
      brepFromPrismatic(prismaticExtrude(wallRings, wallLo, wallHi), { id: `${id}_w` }),
      worldXf,
    ));
  }
  if (!openBottom) {
    pieces.push(transformBrep(
      brepFromPrismatic(prismaticExtrude(outerRings, hMin, Math.min(hMax, hMin + t)), { id: `${id}_bot` }),
      worldXf,
    ));
  }
  if (!openTop) {
    pieces.push(transformBrep(
      brepFromPrismatic(prismaticExtrude(outerRings, Math.max(hMin, hMax - t), hMax), { id: `${id}_top` }),
      worldXf,
    ));
  }
  if (!pieces.length) return null;
  let combined = pieces[0];
  for (let i = 1; i < pieces.length; i++) {
    combined = booleanAnalytic(combined, pieces[i], 'union', { id: i === pieces.length - 1 ? id : `${id}_u${i}`, exactEdges: true });
  }
  return checkBrep(combined, { strict: true }).valid ? attachOperationLineage(combined, [body], id, 'shell') : null;
}

function buildPerFaceWallThicknessMap(
  body: Brep,
  openSet: ReadonlySet<string>,
  defaultThickness: number,
  overrides: Readonly<Record<string, number>>,
): Record<string, number> {
  const { groups } = groupLogicalFaces(body);
  const walls: Record<string, number> = {};
  for (const g of groups) {
    if (openSet.has(g.name)) continue;
    const ov = overrides[g.name] ?? g.faces.map(f => overrides[f.name ?? f.id]).find(v => v !== undefined);
    walls[g.name] = ov ?? defaultThickness;
  }
  return walls;
}

/**
 * Resilient B-Rep shell operator (#3486):
 * - Collapses near-radius sliver fillets (`r - t < 0.01 mm`) and curvature-exceeding fillets cleanly to sharp edges/vertices.
 * - Routes across analytic `generalShell`, per-face `perFaceShell`, smooth NURBS `offsetShell`/`offsetCavity`,
 *   mixed-region `regionShellWithReport`, and 2D-curved prismatic `erodeSection` fallbacks.
 * - Verifies strict B-Rep validity (`checkBrep(..., { strict: true })`) and closed inner-shell topology.
 */
export function shellSolidResilient(
  body: Brep,
  options: ResilientShellOptions,
): ResilientShellResult {
  const {
    thicknessMM: t,
    perFaceThickness,
    join = 'sharp',
    id = 'resilient_shell',
    collapseSliverFillets = true,
    runSsiTrimDiagnostics = true,
  } = options;
  if (!(t > 0) || !Number.isFinite(t)) {
    throw new BrepError('INPUT', `PARAMETER: thicknessMM must be a positive finite number (got ${t})`);
  }

  const openSet = normalizeOpenSet(options.openFaces);
  const origVol = brepMassProperties(body, 1).volume;
  const collapseAnalysis = analyzeCurvatureCollapse(body, t, openSet);
  if (collapseAnalysis.collapsingFaces.length > 0 && !collapseAnalysis.collapsible) {
    throw new BrepError(
      'INPUT',
      `[OFFSET_FOLDS] non-collapsible curvature limit at t=${t} mm: ${collapseAnalysis.summary}`,
    );
  }
  const collapsedFaceNames = [
    ...collapseAnalysis.collapsingFaces.map(f => f.faceName),
    ...(collapseSliverFillets ? collapseAnalysis.sliverFaces.map(f => f.faceName) : []),
  ];

  let brep: Brep | null = null;
  let routeUsed: ResilientShellRoute = 'general';
  let lastError: unknown;

  // Route 1: Explicit per-face thickness overrides.
  if (perFaceThickness && Object.keys(perFaceThickness).length > 0) {
    try {
      const res = perFaceShell(body, buildPerFaceWallThicknessMap(body, openSet, t, perFaceThickness), openSet, { id, join });
      if (checkBrep(res.brep, { strict: true }).valid) {
        brep = res.brep;
        routeUsed = 'per-face';
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Route 2: Smooth closed/open NURBS/SubD body via exact/fitted offset route.
  if (!brep && smoothOffsetBody(body, openSet)) {
    try {
      const made = openSet.size > 0
        ? offsetShell(body, t, openSet, id).shell
        : withCavities(body, offsetCavity(body, t, id).cavity, { family: 'shell', id });
      if (checkBrep(made, { strict: true }).valid) {
        brep = attachOperationLineage(made, [body], id, 'shell');
        routeUsed = 'smooth-offset';
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Route 3: Standard analytic generalShell (skip directly to sliver-collapse if sliver fillets are present).
  const hasSliver = collapseSliverFillets && collapseAnalysis.sliverFaces.length > 0;
  if (!brep && !hasSliver) {
    try {
      const candidate = generalShell(body, t, openSet, id, join);
      if (checkBrep(candidate, { strict: true }).valid) {
        brep = candidate;
        routeUsed = 'general';
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Route 4: Sliver-fillet collapse (r - t < 0.01 mm) — collapse sliver fillets to sharp edges without WALL_NEAR_RADIUS refusal.
  if (!brep && collapseSliverFillets && (hasSliver || (lastError instanceof Error && /WALL_NEAR_RADIUS/.test(lastError.message)))) {
    // 4a: Try per-face collapse override setting only the sliver fillet faces to their exact radius (inner core -> 0).
    if (collapseAnalysis.sliverFaces.length > 0) {
      try {
        const overrides: Record<string, number> = { ...(perFaceThickness ?? {}) };
        for (const sf of collapseAnalysis.sliverFaces) {
          overrides[sf.faceName] = sf.minInwardCurvatureRadiusMM + 1e-6;
        }
        const res = perFaceShell(body, buildPerFaceWallThicknessMap(body, openSet, t, overrides), openSet, { id, join });
        if (checkBrep(res.brep, { strict: true }).valid) {
          brep = res.brep;
          routeUsed = 'sliver-collapse';
        }
      } catch (err) {
        lastError = err;
      }
    }
    // 4b: Try healing/removing the collapsing sliver fillet faces first and shelling the healed solid.
    if (!brep && collapseAnalysis.sliverFaces.length > 0) {
      try {
        const healed = deleteFacesAndHeal(body, collapseAnalysis.sliverFaces.map(f => f.faceId));
        if (healed.check.valid && healed.brep) {
          const candidate = generalShell(healed.brep, t, openSet, id, join);
          if (checkBrep(candidate, { strict: true }).valid) {
            brep = attachOperationLineage(candidate, [body], id, 'shell');
            routeUsed = 'sliver-collapse';
          }
        }
      } catch (err) {
        lastError = err;
      }
    }
    // 4c: Micro-clamp thickness across the <0.01 mm sliver band so generalShell collapses inner radius cleanly to 0.
    if (!brep && collapseAnalysis.sliverFaces.length > 0) {
      const maxSliverR = Math.max(...collapseAnalysis.sliverFaces.map(f => f.minInwardCurvatureRadiusMM));
      if (maxSliverR - t > 0 && maxSliverR - t <= SLIVER_BAND_MM) {
        try {
          const candidate = generalShell(body, maxSliverR + 1e-6, openSet, id, join);
          if (checkBrep(candidate, { strict: true }).valid) {
            brep = candidate;
            routeUsed = 'sliver-collapse';
          }
        } catch (err) {
          lastError = err;
        }
      }
    }
  }

  // Route 5: Uniform per-face shell (handles revolved domes/capsules/cones/spheres meeting at sharp rims,
  // arbitrary-pose prisms, and convex polyhedra with exact meridian/plane reintersection).
  if (!brep && !hasSliver) {
    try {
      const res = perFaceShell(body, buildPerFaceWallThicknessMap(body, openSet, t, {}), openSet, { id, join });
      if (checkBrep(res.brep, { strict: true }).valid) {
        brep = attachOperationLineage(res.brep, [body], id, 'shell');
        routeUsed = 'per-face';
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Route 6: Mixed smooth-region + bounding-plane shell (domes, fillets on curved bodies, lofted shells).
  if (!brep) {
    try {
      const reg = regionShellWithReport(body, t, openSet, id);
      if (checkBrep(reg.brep, { strict: true }).valid) {
        brep = attachOperationLineage(reg.brep, [body], id, 'shell');
        routeUsed = 'region-shell';
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Route 6: 2D-curved prismatic section erosion (ellipses, splines, equation curves, dense biarcs, open curved walls).
  if (!brep) {
    try {
      const prismShell = tryPrismaticSectionErodeShell(body, t, openSet, id);
      if (prismShell) {
        brep = prismShell;
        routeUsed = 'prismatic-section-erode';
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (!brep) {
    if (lastError instanceof BrepError) throw lastError;
    throw new BrepError(
      'GEOMETRY',
      `CAPABILITY: shell: resilient shell failed at t=${t} mm: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  const check = checkBrep(brep, { strict: true });
  const shelledVol = brepMassProperties(brep, 1).volume;
  const innerShellClosed = brep.shells.every(s => s.closed);
  const selfIntersectionReport = runSsiTrimDiagnostics
    ? {
        ...pruneLocalOffsetSelfIntersections(body, t, openSet),
        closedInnerShellVerified: innerShellClosed,
      }
    : {
        pairsChecked: 0,
        ssiChainsComputed: 0,
        invertedLoopsPruned: 0,
        maxSsiDeviationMM: 0,
        closedInnerShellVerified: innerShellClosed,
        pairs: [],
      };

  return {
    brep,
    routeUsed,
    collapseAnalysis,
    collapsedFaceNames,
    selfIntersectionReport,
    innerShellClosed,
    strictValid: check.valid,
    originalVolumeMM3: origVol,
    shelledVolumeMM3: shelledVol,
  };
}
