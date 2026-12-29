// Analytic boolean stitching, cubic/NURBS curve fitting, surface chart unwrapping, and self-touch checks.
import { BrepError, type Brep, buildBrep, flipSense, bilinearSurface, brepGeometry, senseSign, isForward, checkBrepStrict, brepSolidBody } from './brep-core.js';
import { checkBrepWithFrozenScope } from './brep-check-internal.js';
import {
  cachedBrepEntityMaps,
  getCertifiedBooleanBrepMetrics,
  getCertifiedVertexSeparation,
  getPreindexedBrepTopology,
  isCertifiedBooleanBrep,
  setBooleanCertifiedFrozenScope,
  setCertifiedVertexSeparation,
  type BooleanCertifiedFrozenScope,
  type PreindexedBrepTopology,
} from './brep-types-internal.js';
import { analyticDescriptorForPiece } from './analytic-descriptor.js';
import { rulingDirection, cylinderRulingBinding, planarRulingBinding } from './native-chart-boundary.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { type XY, regionRings, segAt as segAtAny, regionArea, type CurveSegment2, segIntegral } from './curved-arrangement.js';
import { nameEdges } from './prismatic-solid.js';
import { curveEvaluator, curveDomain, makeSurface } from '../core/math.js';
import { booleanTolerancesMM, type BooleanTolerances, geometryScaleMM } from '../numeric-policy.js';
import { scale, unit, dot, cross, dist, addScaled, clamp, dir3, midpoint3 } from '../core/vec3.js';
import { Bvh3 } from '../core/bvh.js';
import type { Curve, Surface } from '../types.js';
import { type P3, type Curve3, arcAt, wrap, to3, type GFace, normalOut, TWO_PI } from './analytic-surface.js';
import { midOf, curve3, curve3BoxInto, onCurve, offSurface, pointOf, type Piece, type FrozenFace, type BooleanFaceSourceTrace, type NonManifoldMode, PointSet3, startOf, endOf, curve3Of, exactly, hypotWithin3, part, StitchIncidenceError, nonManifoldContactDiagnostic, buildFaceBvh, DegenerateRays, frozenFaceCache, propagateFrozenFaceCache, type BooleanEdgeSource, recordFaceSources, sourcesOfPiece, getUntouchedHoleLoopOrigin, type UntouchedHoleLoopOrigin, marchedCurveMeta } from './boolean-geometry.js';
import { faceViewOf, classify, clearWhere } from './boolean-regions.js';

const _volP: [number, number] = [0, 0], _volA: [number, number] = [0, 0], _volB: [number, number] = [0, 0];
const VOL_GL8: readonly (readonly [number, number])[] = (() => {
  const x = [0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
  const w = [0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return [...x.map((v, i) => [(1 - v) / 2, w[i] / 2] as const), ...x.map((v, i) => [(1 + v) / 2, w[i] / 2] as const)];
})();
/** Triangulates a piece's sampled domain polygon, splitting pinched outer rings into simple lobes (D209, D270). */
function triangulatePinched(outer: readonly XY[], holes: readonly (readonly XY[])[], tol: number): [number, number, number][] {
  try { return triangulatePolygonWithHoles(outer, holes); } catch (e) {
    if (!(e instanceof BrepError)) throw e;
    const rings: number[][] = [], stack: number[] = [];
    for (let i = 0; i < outer.length; i++) {
      const at = stack.findIndex(k => Math.hypot(outer[k][0] - outer[i][0], outer[k][1] - outer[i][1]) <= tol);
      if (at >= 0) { rings.push(stack.splice(at)); }
      stack.push(i);
    }
    rings.push(stack);
    if (rings.length < 2) throw e;
    const out: [number, number, number][] = [], areas = rings.map(r => { let area = 0; for (let i = 0; i < r.length; i++) { const a = outer[r[i]], b = outer[r[(i + 1) % r.length]]; area += a[0] * b[1] - b[0] * a[1]; } return area; });
    const owner = holes.map(h => rings.findIndex((r, k) => areas[k] > 0 && inRing(h[0], r, outer)));
    if (owner.some(k => k < 0)) throw e;
    const starts: number[] = []; let at = outer.length; for (const h of holes) { starts.push(at); at += h.length; }
    rings.forEach((r, k) => {
      const area = areas[k], ring = area < 0 ? r.slice().reverse() : r, mine = holes.map((_, j) => j).filter(j => owner[j] === k);
      const index = ring.concat(mine.flatMap(j => holes[j].map((_, i) => starts[j] + i)));
      for (const [a, b, c] of triangulatePolygonWithHoles(ring.map(q => outer[q]), mine.map(j => holes[j]))) out.push(area < 0 ? [index[a], index[c], index[b]] : [index[a], index[b], index[c]]);
    });
    return out;
  }
}
/** Whether p lies inside the ring of `pts` indexed by `ring` (even-odd). */
function inRing(p: XY, ring: readonly number[], pts: readonly XY[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = pts[ring[i]], b = pts[ring[j]]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
  return c;
}
import { buildVertexBvh, touchChecked } from './boolean-stitch-self-touch.js';
import { GL3_U, GL3_W, fitPieces, nurbs } from './boolean-stitch-curve-fit.js';
import { clusterSortAxis, collapseSameSurfaceSeamLenses, collapseThinLensEdges, frozenFaceKeepsLoops, frozenFaceKeepsLoopsPre, regionLength, splitTouchingEdges, twicePassed, unspike } from './boolean-stitch-cleanup.js';
import { appendToMapArray } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

export { touchChecked };


export function stitch(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  // (Frozen faces — far from the other operand, kept whole — keep their input loops; their edges are put in first, and a
  // neighbour's boundary along one finds it as a copy of a curve is found. If that does not close up, the whole is rebuilt.)
  if (frozen?.size) { try { return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, frozen, trace, nonManifold); } catch (e) { if (!(e instanceof BrepError)) throw e; } }
  return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, undefined, trace, nonManifold);
}
function stitchWith(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  const tol = tols.baseTol, { solveTol, edgeFitTol, curveSnapTol, vertexMergeTol, marchTol, broadPhasePadTol } = tols;
  const frozenAt: (FrozenFace | null)[] = new Array(pieces.length);
  for (let pi = 0; pi < pieces.length; pi++) frozenAt[pi] = frozen?.get(pieces[pi]) ?? null;
  // Vertices merge a little more loosely than curves are fitted: an edge meeting a surface it touches
  // (a double root, as where a fillet meets a sloping side) lands within √ε of its true point.
  const set = new PointSet3(vertexMergeTol);
  // A closed curve (a full circle as one edge) starts and ends at one vertex: split it in halves.
  const open = (k: Curve3): Curve3[] => {
    if (dist(startOf(k), endOf(k)) > tol) return [k];
    if (k.kind === 'arc') return [{ ...k, sweep: k.sweep / 2 }, { ...k, u: dir3(arcAt(k, k.sweep / 2), k.c), sweep: k.sweep / 2 }];
    if (k.kind === 'param') { const m = (k.t0 + k.t1) / 2; return [{ ...k, t1: m }, { ...k, t0: m }]; }
    return [k];
  };
  // Curves of no length (a domain side at a pole) are not edges.
  const point = (k: Curve3) => [0.25, 0.5, 0.75, 1].every(u => dist(pointOf(k, u), startOf(k)) <= tol);
  // (A piece of an input edge's own curve stays that curve: no fit, D90. A marched B-spline `src` is kept whenever
  // its certified coalescing error meets `fitTol`; tighter strict `edgeFitTolerance` re-fits the raw chain.)
  const fitTol = edgeFitTolerance ?? edgeFitTol;
  const keepOrFit = (x: Curve3): Curve3[] => {
    if (x.kind === 'param' && x.src) {
      if (edgeFitTolerance !== undefined) {
        const meta = marchedCurveMeta.get(x.src);
        if (meta && meta.maxErr > fitTol) {
          const r0 = meta.rawT0 + (meta.rawT1 - meta.rawT0) * x.t0;
          const r1 = meta.rawT0 + (meta.rawT1 - meta.rawT0) * x.t1;
          return fitPieces({ kind: 'param', at: meta.rawAt, t0: r0, t1: r1 }, fitTol, 0, true);
        }
      }
      return [x];
    }
    return fitPieces(x, fitTol, 0, edgeFitTolerance !== undefined);
  };
  const ringsOf = (p: Piece) => regionRings(p.region).map(r => r.flatMap(g => { const k = curve3Of(p.face, g, solveTol); return point(k) ? [] : open(exactEdges && k.kind === 'param' && k.exact ? exactly(k, solveTol) : k).flatMap(keepOrFit); }));
  // (A frozen face's input records, its loops outer first.)
  const records = (b: Brep) => cachedBrepEntityMaps(b);
  const preTopoCache = new Map<Brep, PreindexedBrepTopology | null>();
  const preTopoOf = (b: Brep): PreindexedBrepTopology | null => {
    let t = preTopoCache.get(b);
    if (t === undefined) {
      const got = getPreindexedBrepTopology(b);
      t = got?.allBackpointersAndLoopsValid ? got : null;
      preTopoCache.set(b, t);
    }
    return t;
  };
  const preFaceSrcIdx = (pi: number, z: FrozenFace): number => {
    const pre = preTopoOf(z.brep);
    if (!pre) return -1;
    const si = pieces[pi].face.srcIdx;
    return si !== undefined && z.brep.faces[si] === z.face ? si : -1;
  };
  const forEachPreFaceCoedge = (
    b: Brep,
    pre: PreindexedBrepTopology,
    srcIdx: number,
    visit: (ci: number, ei: number) => void,
  ): void => {
    const ls = pre.fLoopStart[srcIdx], ll = pre.fLoopLen[srcIdx];
    if (ll === 1 || b.loops[ls].kind === 'outer') {
      for (let k = 0; k < ll; k++) {
        const lIdx = ls + k, cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
        for (let ci = 0; ci < cl; ci++) visit(cs + ci, pre.cEdgeIdx[cs + ci]);
      }
      return;
    }
    let outerIdx = ls;
    for (let k = 1; k < ll; k++) {
      if (b.loops[ls + k].kind === 'outer') { outerIdx = ls + k; break; }
    }
    const ocs = pre.lCoedgeStart[outerIdx], ocl = pre.lCoedgeLen[outerIdx];
    for (let ci = 0; ci < ocl; ci++) visit(ocs + ci, pre.cEdgeIdx[ocs + ci]);
    for (let k = 0; k < ll; k++) {
      const lIdx = ls + k;
      if (lIdx === outerIdx) continue;
      const cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
      for (let ci = 0; ci < cl; ci++) visit(cs + ci, pre.cEdgeIdx[cs + ci]);
    }
  };
  const loopsOf = new Map<FrozenFace, Brep['coedges'][number][][]>();
  const frozenLoops = (z: FrozenFace) => {
    let L = loopsOf.get(z);
    if (!L) {
      const R = records(z.brep);
      const fl = z.face.loops;
      if (fl.length === 1) {
        const coIds = R.loops.get(fl[0])!.coedges;
        const row: Brep['coedges'][number][] = new Array(coIds.length);
        for (let i = 0; i < coIds.length; i++) row[i] = R.coedges.get(coIds[i])!;
        L = [row];
      } else {
        const outer = fl.find(l => R.loops.get(l)!.kind === 'outer')!;
        L = [outer, ...fl.filter(l => l !== outer)].map(l => R.loops.get(l)!.coedges.map(c => R.coedges.get(c)!));
      }
      loopsOf.set(z, L);
    }
    return L;
  };
  // (A frozen face stays frozen only where its rebuilt boundary would be its input loops one for one — no curve left out,
  // halved or fitted in pieces — so the result's edges are the full rebuild's.)
  const rings: Curve3[][][] = new Array(pieces.length);
  const frozenOwnedEdges = new Map<Brep, Set<string>>();
  const frozenOwnedEdgeMask = new Map<Brep, Uint8Array>();
  let anyFrozenOwned = false;
  for (let pi = 0; pi < pieces.length; pi++) {
    const z = frozenAt[pi];
    if (!z) continue;
    const p = pieces[pi];
    const srcIdx = preFaceSrcIdx(pi, z);
    const pre = srcIdx >= 0 ? preTopoOf(z.brep) : null;
    let stayedFrozen = false;
    let L: Brep['coedges'][number][][] | undefined;
    if (edgeFitTolerance === undefined) {
      const meta = frozenFaceCache.get(z.face);
      const validMeta = meta && meta.tol === tol ? meta : undefined;
      let keeps: boolean | undefined = validMeta ? (exactEdges ? validMeta.keepsLoopsExactTrue : validMeta.keepsLoopsExactFalse) : undefined;
      if (keeps === undefined) {
        if (pre) {
          keeps = frozenFaceKeepsLoopsPre(p.face.surf, z.brep, pre, srcIdx, tol, exactEdges);
        } else {
          L = frozenLoops(z);
          keeps = frozenFaceKeepsLoops(p.face.surf, L, records(z.brep), tol, exactEdges);
        }
        if (validMeta) {
          if (exactEdges) validMeta.keepsLoopsExactTrue = keeps;
          else validMeta.keepsLoopsExactFalse = keeps;
        }
      }
      if (keeps) { rings[pi] = []; stayedFrozen = true; }
    }
    if (!stayedFrozen) {
      L ??= frozenLoops(z);
      const rs = ringsOf(p);
      if (rs.length !== L.length || rs.some((r, i) => r.length !== L![i].length)) {
        frozenAt[pi] = null;
        rings[pi] = rs;
      } else {
        rings[pi] = [];
        stayedFrozen = true;
      }
    }
    if (stayedFrozen) {
      anyFrozenOwned = true;
      if (pre) {
        let mask = frozenOwnedEdgeMask.get(z.brep);
        if (!mask) { mask = new Uint8Array(z.brep.edges.length); frozenOwnedEdgeMask.set(z.brep, mask); }
        forEachPreFaceCoedge(z.brep, pre, srcIdx, (_ci, ei) => { mask![ei] = 1; });
      } else {
        L ??= frozenLoops(z);
        let owned = frozenOwnedEdges.get(z.brep);
        if (!owned) { owned = new Set<string>(); frozenOwnedEdges.set(z.brep, owned); }
        for (let li = 0; li < L.length; li++) {
          const row = L[li];
          for (let ci = 0; ci < row.length; ci++) owned.add(row[ci].edge);
        }
      }
    }
  }
  const certifiedHoleOperand = new Map<Brep, boolean>();
  const isHoleOperandCertified = (b: Brep): boolean => {
    let ok = certifiedHoleOperand.get(b);
    if (ok === undefined) { ok = isCertifiedBooleanBrep(b); certifiedHoleOperand.set(b, ok); }
    return ok;
  };
  const frozenHoleOrigins: ((UntouchedHoleLoopOrigin | null)[] | null)[] = new Array(pieces.length).fill(null);
  const mapSingleRing = (f: GFace, r: readonly CurveSegment2[]): Curve3[] =>
    r.flatMap(g => {
      const k = curve3Of(f, g, solveTol);
      return point(k)
        ? []
        : open(exactEdges && k.kind === 'param' && k.exact ? exactly(k, solveTol) : k).flatMap(keepOrFit);
    });
  for (let pi = 0; pi < pieces.length; pi++) {
    if (frozenAt[pi] || rings[pi] !== undefined) continue;
    const p = pieces[pi];
    const reg = p.region;
    if (edgeFitTolerance !== undefined || p.out !== 1 || reg.holes.length === 0 || !anyFrozenOwned) {
      rings[pi] = ringsOf(p);
      continue;
    }
    const rawRings = regionRings(reg);
    const pieceRings: Curve3[][] = new Array(rawRings.length);
    pieceRings[0] = mapSingleRing(p.face, rawRings[0]);
    let pieceHoleOrigins: (UntouchedHoleLoopOrigin | null)[] | null = null;
    for (let ri = 1; ri < rawRings.length; ri++) {
      const hRing = rawRings[ri];
      const origin = getUntouchedHoleLoopOrigin(hRing);
      let allTwinsFrozen = false;
      const origLen = origin ? (origin.coedgeLen ?? origin.coedges?.length ?? 0) : 0;
      if (origin && origLen > 0 && isHoleOperandCertified(origin.brep)) {
        const mask = frozenOwnedEdgeMask.get(origin.brep);
        if (mask && origin.pre && origin.coedgeStart !== undefined && origin.coedgeLen !== undefined) {
          allTwinsFrozen = true;
          const cs = origin.coedgeStart, cl = origin.coedgeLen, cEdge = origin.pre.cEdgeIdx;
          for (let ci = 0; ci < cl; ci++) {
            if (!mask[cEdge[cs + ci]]) { allTwinsFrozen = false; break; }
          }
        } else if (mask && origin.edgeIndices) {
          allTwinsFrozen = true;
          const eIdxs = origin.edgeIndices;
          for (let ci = 0; ci < eIdxs.length; ci++) {
            if (!mask[eIdxs[ci]]) { allTwinsFrozen = false; break; }
          }
        } else if (origin.coedges) {
          const owned = frozenOwnedEdges.get(origin.brep);
          if (owned) {
            allTwinsFrozen = true;
            const coList = origin.coedges;
            for (let ci = 0; ci < coList.length; ci++) {
              if (!owned.has(coList[ci].edge)) { allTwinsFrozen = false; break; }
            }
          } else if (mask) {
            const em = records(origin.brep).edgeIdx;
            allTwinsFrozen = true;
            const coList = origin.coedges;
            for (let ci = 0; ci < coList.length; ci++) {
              const ei = em.get(coList[ci].edge);
              if (ei === undefined || !mask[ei]) { allTwinsFrozen = false; break; }
            }
          }
        }
      }
      if (allTwinsFrozen) {
        if (!pieceHoleOrigins) pieceHoleOrigins = new Array(rawRings.length).fill(null);
        pieceHoleOrigins[ri] = origin!;
        pieceRings[ri] = [];
      } else {
        pieceRings[ri] = mapSingleRing(p.face, hRing);
      }
    }
    frozenHoleOrigins[pi] = pieceHoleOrigins;
    rings[pi] = pieceRings;
  }
  // (Non-frozen curve endpoints and non-primary-certified frozen operands go into PointSet3.grid first; then a single
  // primary frozen operand whose certified vertex separation exceeds vertexMergeTol probes PointSet3.grid via
  // findOrAppendCertified without allocating grid buckets for untouched vertices, #5148.)
  let certSeparatedBrep: Brep | null = null;
  for (let pi = 0; pi < rings.length; pi++) {
    const z = frozenAt[pi];
    if (z && getCertifiedVertexSeparation(z.brep) >= vertexMergeTol && preFaceSrcIdx(pi, z) >= 0) {
      certSeparatedBrep = z.brep;
      break;
    }
  }
  const addedVertex = new Map<Brep, Map<string, number>>();
  const addedVertIdx = new Map<Brep, Int32Array>();
  const ringEnds: (Int32Array[] | null)[] = new Array(rings.length);
  for (let pi = 0; pi < rings.length; pi++) {
    const z = frozenAt[pi];
    if (z) {
      ringEnds[pi] = null;
      if (z.brep === certSeparatedBrep && preFaceSrcIdx(pi, z) >= 0) continue;
      const srcIdx = preFaceSrcIdx(pi, z);
      const pre = srcIdx >= 0 ? preTopoOf(z.brep) : null;
      if (pre) {
        let vArr = addedVertIdx.get(z.brep);
        if (!vArr) { vArr = new Int32Array(z.brep.vertices.length).fill(-1); addedVertIdx.set(z.brep, vArr); }
        const bVerts = z.brep.vertices;
        forEachPreFaceCoedge(z.brep, pre, srcIdx, (_ci, ei) => {
          const v0 = pre.eV0Idx[ei], v1 = pre.eV1Idx[ei];
          if (vArr![v0] < 0) vArr![v0] = set.add(bVerts[v0].point as P3);
          if (vArr![v1] < 0) vArr![v1] = set.add(bVerts[v1].point as P3);
        });
      } else {
        const R = records(z.brep); let seen = addedVertex.get(z.brep); if (!seen) { seen = new Map(); addedVertex.set(z.brep, seen); }
        for (const loop of frozenLoops(z)) for (const c of loop) for (const v of R.edges.get(c.edge)!.vertices) if (!seen.has(v)) seen.set(v, set.add(R.vertices.get(v)!.point as P3));
      }
      continue;
    }
    const ps = rings[pi];
    const re: Int32Array[] = new Array(ps.length);
    for (let ri = 0; ri < ps.length; ri++) {
      const ring = ps[ri], ev = new Int32Array(ring.length * 2);
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki];
        ev[ki * 2] = set.add(startOf(k));
        ev[ki * 2 + 1] = set.add(endOf(k));
      }
      re[ri] = ev;
    }
    ringEnds[pi] = re;
  }
  if (certSeparatedBrep !== null) {
    const pre = preTopoOf(certSeparatedBrep)!;
    let vArr = addedVertIdx.get(certSeparatedBrep);
    if (!vArr) { vArr = new Int32Array(certSeparatedBrep.vertices.length).fill(-1); addedVertIdx.set(certSeparatedBrep, vArr); }
    const bVerts = certSeparatedBrep.vertices;
    for (let pi = 0; pi < rings.length; pi++) {
      const z = frozenAt[pi];
      if (!z || z.brep !== certSeparatedBrep) continue;
      const srcIdx = preFaceSrcIdx(pi, z);
      if (srcIdx < 0) continue;
      forEachPreFaceCoedge(certSeparatedBrep, pre, srcIdx, (_ci, ei) => {
        const v0 = pre.eV0Idx[ei], v1 = pre.eV1Idx[ei];
        if (vArr![v0] < 0) vArr![v0] = set.findOrAppendCertified(bVerts[v0].point as P3);
        if (vArr![v1] < 0) vArr![v1] = set.findOrAppendCertified(bVerts[v1].point as P3);
      });
    }
  }
  const P = set.points;
  // Consecutive pieces of one ring meet at one vertex: a traced curve's end lands within its tracing
  // tolerance of the exact curve it meets, more loosely than vertices merge.
  const alias = new Int32Array(P.length);
  for (let i = 0; i < P.length; i++) alias[i] = i;
  const canon = (i: number): number => { while (alias[i] !== i) i = alias[i] = alias[alias[i]]; return i; };
  for (let pi = 0; pi < rings.length; pi++) {
    const re = ringEnds[pi];
    if (!re) continue;
    for (let ri = 0; ri < re.length; ri++) {
      const ev = re[ri], rLen = ev.length >> 1;
      for (let i = 0; i < rLen; i++) {
        const nextI = i + 1 < rLen ? i + 1 : 0;
        const a = canon(ev[i * 2 + 1]), b = canon(ev[nextI * 2]);
        if (a !== b && dist(P[a], P[b]) <= marchTol) alias[b] = a;
      }
    }
  }
  // Split at every vertex lying on a curve (T-junctions between neighbouring pieces).
  const edges: { id: string; k?: Curve3; v: [number, number]; mid?: P3; by: number; curve?: Curve; srcEdge?: Brep['edges'][number] }[] = [];
  const betweenFirst = new Map<number, number>();
  let betweenExtra: Map<number, number[]> | null = null;
  const edgeCurveOf = (rec: { k?: Curve3; curve?: Curve }): Curve3 => rec.k ?? (rec.k = curve3(rec.curve!, true));
  const edgeMidOf = (rec: { k?: Curve3; mid?: P3; curve?: Curve }): P3 => rec.mid ?? (rec.mid = midOf(edgeCurveOf(rec)));
  let piece = -1, collapsed = 0;
  const EDGE_KEY_STRIDE = 67108864;
  const matchesBetweenCandidate = (i: number, k: Curve3, kLoose: boolean, getMid: () => P3): boolean => {
    const ek = edgeCurveOf(edges[i]);
    const eps = kLoose || (ek.kind === 'param' && !ek.exact) ? marchTol : curveSnapTol;
    const mid = getMid();
    const em = edgeMidOf(edges[i]);
    return hypotWithin3(em[0] - mid[0], em[1] - mid[1], em[2] - mid[2], eps) || onCurve(ek, mid, eps) !== null;
  };
  const insertBetween = (key: number, idx: number): void => {
    const first = betweenFirst.get(key);
    if (first === undefined) {
      betweenFirst.set(key, idx);
      return;
    }
    if (!betweenExtra) betweenExtra = new Map<number, number[]>();
    let list = betweenExtra.get(key);
    if (!list) { list = []; betweenExtra.set(key, list); }
    list.push(idx);
  };
  const edgeOf = (k: Curve3, a: number, b: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi;
    const first = betweenFirst.get(key);
    let e = -1;
    let mid: P3 | undefined;
    if (first !== undefined) {
      const kLoose = k.kind === 'param' && !k.exact;
      const getMid = (): P3 => (mid ??= midOf(k));
      if (matchesBetweenCandidate(first, k, kLoose, getMid)) {
        e = first;
      } else if (betweenExtra !== null) {
        const list = betweenExtra.get(key);
        if (list !== undefined) {
          for (let li = 0; li < list.length; li++) {
            if (matchesBetweenCandidate(list[li], k, kLoose, getMid)) { e = list[li]; break; }
          }
        }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push(mid !== undefined ? { id: `${id}_e${e}`, k, v: [a, b], mid, by: piece } : { id: `${id}_e${e}`, k, v: [a, b], by: piece });
      insertBetween(key, e);
    } else if (edges[e].by === piece && (k.kind === 'param' || edgeCurveOf(edges[e]).kind === 'param')) collapsed++;
    return { edge: edges[e].id, edgeIndex: -1, sense: (edges[e].v[0] === a ? 'forward' : 'reversed') as 'forward' | 'reversed', index: e };
  };
  // (Only canonical vertices overlapping at least one active non-frozen curve's tol-padded 3D AABB can split an active curve.)
  let activeCurveCount = 0;
  for (let pi = 0; pi < rings.length; pi++) {
    if (frozenAt[pi]) continue;
    const ps = rings[pi], holeOrigs = frozenHoleOrigins[pi];
    for (let ri = 0; ri < ps.length; ri++) {
      if (holeOrigs?.[ri]) continue;
      activeCurveCount += ps[ri].length;
    }
  }
  const activeCurveBoxes = new Float64Array(activeCurveCount * 6);
  let uLo0 = Infinity, uLo1 = Infinity, uLo2 = Infinity, uHi0 = -Infinity, uHi1 = -Infinity, uHi2 = -Infinity;
  let acCursor = 0;
  const activeEndpointMask = new Uint8Array(P.length);
  for (let pi = 0; pi < rings.length; pi++) {
    if (frozenAt[pi]) continue;
    const ps = rings[pi], holeOrigs = frozenHoleOrigins[pi], re = ringEnds[pi]!;
    for (let ri = 0; ri < ps.length; ri++) {
      if (holeOrigs?.[ri]) continue;
      const ring = ps[ri], ev = re[ri];
      for (let ki = 0; ki < ring.length; ki++) {
        activeEndpointMask[canon(ev[ki * 2])] = 1;
        activeEndpointMask[canon(ev[ki * 2 + 1])] = 1;
        const bo = acCursor * 6;
        curve3BoxInto(ring[ki], tol, activeCurveBoxes, bo);
        if (activeCurveBoxes[bo] < uLo0) uLo0 = activeCurveBoxes[bo];
        if (activeCurveBoxes[bo + 1] < uLo1) uLo1 = activeCurveBoxes[bo + 1];
        if (activeCurveBoxes[bo + 2] < uLo2) uLo2 = activeCurveBoxes[bo + 2];
        if (activeCurveBoxes[bo + 3] > uHi0) uHi0 = activeCurveBoxes[bo + 3];
        if (activeCurveBoxes[bo + 4] > uHi1) uHi1 = activeCurveBoxes[bo + 4];
        if (activeCurveBoxes[bo + 5] > uHi2) uHi2 = activeCurveBoxes[bo + 5];
        acCursor++;
      }
    }
  }
  const candidateVerts: number[] = [];
  if (activeCurveCount > 0 && uLo0 <= uHi0) {
    const checkIndividualBoxes = activeCurveCount <= 32;
    const boxEnd = activeCurveCount * 6;
    for (let vi = 0; vi < P.length; vi++) {
      if (alias[vi] !== vi) continue;
      const pt = P[vi], px = pt[0], py = pt[1], pz = pt[2];
      if (px < uLo0 || px > uHi0 || py < uLo1 || py > uHi1 || pz < uLo2 || pz > uHi2) continue;
      if (checkIndividualBoxes) {
        let hitAny = false;
        for (let bo = 0; bo < boxEnd; bo += 6) {
          if (
            px >= activeCurveBoxes[bo] && px <= activeCurveBoxes[bo + 3] &&
            py >= activeCurveBoxes[bo + 1] && py <= activeCurveBoxes[bo + 4] &&
            pz >= activeCurveBoxes[bo + 2] && pz <= activeCurveBoxes[bo + 5]
          ) {
            hitAny = true;
            break;
          }
        }
        if (!hitAny) continue;
      }
      candidateVerts.push(vi);
      activeEndpointMask[vi] = 1;
    }
  }
  // (Frozen faces' edges first, each once: their input curves, between their vertices; only frozen edges whose both
  // endpoints are active endpoints can ever be queried by edgeOf, skipping thousands of betweenFirst Map.sets, #5148.)
  const frozenEdge = new Map<Brep, Map<string, number>>();
  const frozenEdgeIdx = new Map<Brep, Int32Array>();
  const skippedBetween = { count: 0 };
  const addFrozenEdge = (e: { curve: Curve } & Brep['edges'][number], a: number, b: number): number => {
    if (a === b) throw new BrepError('TOPOLOGY', 'analytic Boolean: a frozen face has a closed edge');
    const i = edges.length;
    edges.push({ id: `${id}_e${i}`, v: [a, b], by: -1, curve: e.curve, srcEdge: e });
    if (activeEndpointMask[a] && activeEndpointMask[b]) {
      const lo = a < b ? a : b, hi = a < b ? b : a;
      insertBetween(lo * EDGE_KEY_STRIDE + hi, i);
    } else {
      skippedBetween.count++;
    }
    return i;
  };
  for (let pi = 0; pi < pieces.length; pi++) {
    const z = frozenAt[pi]; if (!z) continue;
    const srcIdx = preFaceSrcIdx(pi, z);
    const pre = srcIdx >= 0 ? preTopoOf(z.brep) : null;
    if (pre) {
      const vArr = addedVertIdx.get(z.brep)!;
      let eArr = frozenEdgeIdx.get(z.brep);
      if (!eArr) { eArr = new Int32Array(z.brep.edges.length).fill(-1); frozenEdgeIdx.set(z.brep, eArr); }
      const bEdges = z.brep.edges;
      forEachPreFaceCoedge(z.brep, pre, srcIdx, (_ci, ei) => {
        if (eArr![ei] >= 0) return;
        const e = bEdges[ei];
        eArr![ei] = addFrozenEdge(e, canon(vArr[pre.eV0Idx[ei]]), canon(vArr[pre.eV1Idx[ei]]));
      });
    } else {
      const R = records(z.brep), vIdx = addedVertex.get(z.brep)!; let seen = frozenEdge.get(z.brep); if (!seen) { seen = new Map(); frozenEdge.set(z.brep, seen); }
      for (const loop of frozenLoops(z)) for (const c of loop) {
        if (seen.has(c.edge)) continue;
        const e = R.edges.get(c.edge)!;
        seen.set(c.edge, addFrozenEdge(e, canon(vIdx.get(e.vertices[0])!), canon(vIdx.get(e.vertices[1])!)));
      }
    }
  }
  let filteredVertexBvh: Bvh3 | null = null;
  if (candidateVerts.length > 64) {
    const subPts: P3[] = new Array(candidateVerts.length);
    for (let ci = 0; ci < candidateVerts.length; ci++) subPts[ci] = P[candidateVerts[ci]];
    filteredVertexBvh = buildVertexBvh(subPts);
  }
  const nearHits: number[] = [];
  let acQueryCursor = 0;
  const loops: { edge: string; edgeIndex: number; sense: 'forward' | 'reversed'; index: number }[][][] = new Array(rings.length);
  for (let pi = 0; pi < rings.length; pi++) {
    const ps = rings[pi];
    const z = frozenAt[pi];
    if (z) {
      const srcIdx = preFaceSrcIdx(pi, z);
      const pre = srcIdx >= 0 ? preTopoOf(z.brep) : null;
      const eArr = pre ? frozenEdgeIdx.get(z.brep) : undefined;
      if (pre && eArr) {
        const ls = pre.fLoopStart[srcIdx], ll = pre.fLoopLen[srcIdx];
        const bLoops = z.brep.loops, bCoedges = z.brep.coedges;
        const faceOut: { edge: string; edgeIndex: number; sense: 'forward' | 'reversed'; index: number }[][] = new Array(ll);
        const buildLoopRow = (lIdx: number) => {
          const cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
          const row: { edge: string; edgeIndex: number; sense: 'forward' | 'reversed'; index: number }[] = new Array(cl);
          for (let ci = 0; ci < cl; ci++) {
            const c = bCoedges[cs + ci], idx = eArr[pre.cEdgeIdx[cs + ci]];
            row[ci] = { edge: edges[idx].id, edgeIndex: -1, sense: c.sense, index: idx };
          }
          return row;
        };
        if (ll === 1 || bLoops[ls].kind === 'outer') {
          for (let k = 0; k < ll; k++) faceOut[k] = buildLoopRow(ls + k);
        } else {
          let outerIdx = ls;
          for (let k = 1; k < ll; k++) if (bLoops[ls + k].kind === 'outer') { outerIdx = ls + k; break; }
          faceOut[0] = buildLoopRow(outerIdx);
          let w = 1;
          for (let k = 0; k < ll; k++) if (ls + k !== outerIdx) faceOut[w++] = buildLoopRow(ls + k);
        }
        loops[pi] = faceOut;
      } else {
        const fMap = frozenEdge.get(z.brep)!;
        loops[pi] = frozenLoops(z).map(loop => loop.map(c => { const i = fMap.get(c.edge)!; return { edge: edges[i].id, edgeIndex: -1, sense: c.sense, index: i }; }));
      }
      continue;
    }
    piece = pi;
    const re = ringEnds[pi]!;
    const holeOrigs = frozenHoleOrigins[pi];
    const pieceOut: ReturnType<typeof edgeOf>[][] = new Array(ps.length);
    for (let ri = 0; ri < ps.length; ri++) {
      const ring = ps[ri];
      const hOrig = holeOrigs ? holeOrigs[ri] : null;
      if (hOrig) {
        const eArr = frozenEdgeIdx.get(hOrig.brep);
        if (eArr && hOrig.pre && hOrig.coedgeStart !== undefined && hOrig.coedgeLen !== undefined) {
          const cs = hOrig.coedgeStart, cl = hOrig.coedgeLen, cEdge = hOrig.pre.cEdgeIdx;
          const bCoedges = hOrig.brep.coedges;
          const fastLoop: ReturnType<typeof edgeOf>[] = new Array(cl);
          for (let ci = 0; ci < cl; ci++) {
            const idx = eArr[cEdge[cs + ci]];
            fastLoop[ci] = { edge: edges[idx].id, edgeIndex: -1, sense: bCoedges[cs + ci].sense, index: idx };
          }
          pieceOut[ri] = fastLoop;
          continue;
        }
        const coList = hOrig.coedges!;
        const fastLoop: ReturnType<typeof edgeOf>[] = new Array(coList.length);
        if (eArr && hOrig.edgeIndices) {
          const eIdxs = hOrig.edgeIndices;
          for (let ci = 0; ci < coList.length; ci++) {
            const idx = eArr[eIdxs[ci]];
            fastLoop[ci] = { edge: edges[idx].id, edgeIndex: -1, sense: coList[ci].sense, index: idx };
          }
        } else {
          const fMap = frozenEdge.get(hOrig.brep);
          const em = fMap ? null : records(hOrig.brep).edgeIdx;
          const fallbackArr = fMap ? null : eArr!;
          for (let ci = 0; ci < coList.length; ci++) {
            const c = coList[ci];
            const idx = fMap ? fMap.get(c.edge)! : fallbackArr![em!.get(c.edge)!];
            fastLoop[ci] = { edge: edges[idx].id, edgeIndex: -1, sense: c.sense, index: idx };
          }
        }
        pieceOut[ri] = fastLoop;
        continue;
      }
      const ev = re[ri];
      const out: ReturnType<typeof edgeOf>[] = [];
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki], a = canon(ev[ki * 2]), b = canon(ev[ki * 2 + 1]);
        const bo = acQueryCursor * 6;
        acQueryCursor++;
        let stops: { t: number; v: number }[] | null = null;
        if (candidateVerts.length > 0) {
          const lo0 = activeCurveBoxes[bo], lo1 = activeCurveBoxes[bo + 1], lo2 = activeCurveBoxes[bo + 2];
          const hi0 = activeCurveBoxes[bo + 3], hi1 = activeCurveBoxes[bo + 4], hi2 = activeCurveBoxes[bo + 5];
          if (filteredVertexBvh !== null) {
            nearHits.length = 0;
            filteredVertexBvh.queryBox(lo0, lo1, lo2, hi0, hi1, hi2, 0, nearHits);
            for (let hi = 0; hi < nearHits.length; hi++) {
              const v = candidateVerts[nearHits[hi]];
              if (v === a || v === b) continue;
              const t = onCurve(k, P[v], tol);
              if (t !== null) {
                if (stops === null) stops = [{ t: 0, v: a }];
                stops.push({ t, v });
              }
            }
          } else {
            for (let ci = 0; ci < candidateVerts.length; ci++) {
              const v = candidateVerts[ci];
              if (v === a || v === b) continue;
              const pt = P[v];
              if (pt[0] < lo0 || pt[0] > hi0 || pt[1] < lo1 || pt[1] > hi1 || pt[2] < lo2 || pt[2] > hi2) continue;
              const t = onCurve(k, pt, tol);
              if (t !== null) {
                if (stops === null) stops = [{ t: 0, v: a }];
                stops.push({ t, v });
              }
            }
          }
        }
        if (stops === null) {
          if (a !== b) out.push(edgeOf(part(k, 0, 1, P[a], P[b]), a, b));
        } else {
          stops.sort((x, y) => x.t - y.t);
          stops.push({ t: 1, v: b });
          for (let i = 0; i + 1 < stops.length; i++) {
            if (stops[i].v !== stops[i + 1].v) out.push(edgeOf(part(k, stops[i].t, stops[i + 1].t, P[stops[i].v], P[stops[i + 1].v]), stops[i].v, stops[i + 1].v));
          }
        }
      }
      pieceOut[ri] = out;
    }
    loops[pi] = pieceOut;
  }
  for (let pi = 0; pi < loops.length; pi++) {
    if (frozenAt[pi]) continue;
    const f = pieces[pi].face, ls = loops[pi], holeOrigs = frozenHoleOrigins[pi];
    for (let k = 0; k < ls.length; k++) {
      if (holeOrigs?.[k]) continue;
      unspike(ls[k], k > 0 ? 0 : 3, f.surf.kind !== 'plane' ? f : undefined, edges, marchTol);
    }
    for (let k = ls.length - 1; k > 0; k--) if (!ls[k].length) ls.splice(k, 1);
  }
  const keepNonManifold = nonManifold === 'keep';
  const sheetMode = nonManifold === 'sheet';
  const droppedSpurPieces = new Set<number>();
  const collapsedLensEdges = new Set<number>();
  const extendedSurfaces = new Map<number, { surface: Surface; sense: 'forward' | 'reversed' }>();
  if (!keepNonManifold && !sheetMode) {
    const lensDropTol = Math.max(marchTol, 2 * Math.max(curveSnapTol, inputTol));
    const isSelfCancelingLensPiece = (pi: number): boolean => {
      if (frozenAt[pi] || droppedSpurPieces.has(pi)) return false;
      const fl = loops[pi];
      if (fl.length !== 1 || fl[0].length !== 2 || fl[0][0].index !== fl[0][1].index || fl[0][0].sense === fl[0][1].sense) return false;
      const area = Math.abs(regionArea(pieces[pi].region));
      if (area <= marchTol * marchTol) return true;
      // Thin self-canceling lens [e rev, e fwd] whose interior witness lies on the shared edge within tolerance (#5290).
      // Genuine closed periodic faces (e.g. full sphere with one seam edge) have interior witness far from the seam.
      const e = fl[0][0].index, rec = edges[e];
      if (area > regionLength(pieces[pi].region) * lensDropTol) return false;
      const witness = pieces[pi].key;
      const p0 = P[rec.v[0]], p1 = P[rec.v[1]];
      if (
        hypotWithin3(witness[0] - p0[0], witness[1] - p0[1], witness[2] - p0[2], lensDropTol)
        || hypotWithin3(witness[0] - p1[0], witness[1] - p1[1], witness[2] - p1[2], lensDropTol)
        || onCurve(edgeCurveOf(rec), witness, lensDropTol) !== null
      ) return true;
      return false;
    };
    const dropSelfCancelingLenses = (): void => {
      const preSpurs: number[] = [];
      for (let pi = 0; pi < loops.length; pi++) if (isSelfCancelingLensPiece(pi)) preSpurs.push(pi);
      if (preSpurs.length > 0 && preSpurs.length + droppedSpurPieces.size < pieces.length) {
        for (const pi of preSpurs) {
          collapsedLensEdges.add(loops[pi][0][0].index);
          loops[pi].length = 0;
          droppedSpurPieces.add(pi);
        }
      }
    };
    dropSelfCancelingLenses();
    // Targeted open-edge T-junction split (#5124): if a 1-use open edge passes within curveSnapTol
    // (the same tolerance edgeOf uses to pair edges) of a vertex belonging to other 1-use open edges
    // (e.g. a sphere seam crossing a cutting plane near a pole, 2.3e-6 mm off the plane), split ONLY
    // that open edge at the open-edge vertices without disturbing already-manifold 2-use edges.
    const preUse = new Int32Array(edges.length);
    for (let pi = 0; pi < loops.length; pi++) {
      for (let li = 0; li < loops[pi].length; li++) {
        const ring = loops[pi][li];
        for (let ki = 0; ki < ring.length; ki++) preUse[ring[ki].index]++;
      }
    }
    const openVerts = new Set<number>();
    for (let ei = 0; ei < preUse.length; ei++) {
      if (preUse[ei] === 1) {
        openVerts.add(edges[ei].v[0]);
        openVerts.add(edges[ei].v[1]);
      }
    }
    if (openVerts.size > 0) {
      if (skippedBetween.count > 0) {
        for (let ei = 0; ei < edges.length; ei++) {
          const rec = edges[ei];
          if (rec.by !== -1) break;
          const a = rec.v[0], b = rec.v[1];
          if (!(activeEndpointMask[a] && activeEndpointMask[b])) {
            const lo = a < b ? a : b, hi = a < b ? b : a;
            insertBetween(lo * EDGE_KEY_STRIDE + hi, ei);
          }
        }
      }
      const splitOpenEdgesAtTol = (splitTol: number, curUse: Int32Array, verts: readonly number[]): boolean => {
        let didSplit = false;
        for (let pi = 0; pi < loops.length; pi++) {
          if (frozenAt[pi]) continue;
          piece = pi;
          const ls = loops[pi];
          for (let li = 0; li < ls.length; li++) {
            const ring = ls[li];
            let changed = false;
            for (let ki = 0; ki < ring.length; ki++) {
              const idx = ring[ki].index;
              if (idx < curUse.length && curUse[idx] === 1) { changed = true; break; }
            }
            if (!changed) continue;
            const nextRing: ReturnType<typeof edgeOf>[] = [];
            for (let ki = 0; ki < ring.length; ki++) {
              const co = ring[ki], idx = co.index;
              if (idx >= curUse.length || curUse[idx] !== 1) { nextRing.push(co); continue; }
              const rec = edges[idx], a = rec.v[0], b = rec.v[1], k = edgeCurveOf(rec);
              const chord = dist(P[a], P[b]);
              const effTol = splitTol > curveSnapTol ? Math.min(splitTol, Math.max(curveSnapTol, chord * 0.25)) : splitTol;
              let stops: { t: number; v: number }[] | null = null;
              for (let vi = 0; vi < verts.length; vi++) {
                const v = verts[vi];
                if (v === a || v === b) continue;
                const t = onCurve(k, P[v], effTol);
                if (t !== null) {
                  if (stops === null) stops = [{ t: 0, v: a }];
                  stops.push({ t, v });
                }
              }
              if (stops === null) { nextRing.push(co); continue; }
              didSplit = true;
              stops.sort((x, y) => x.t - y.t);
              stops.push({ t: 1, v: b });
              const subs: ReturnType<typeof edgeOf>[] = [];
              for (let si = 0; si + 1 < stops.length; si++) {
                if (stops[si].v !== stops[si + 1].v) {
                  subs.push(edgeOf(part(k, stops[si].t, stops[si + 1].t, P[stops[si].v], P[stops[si + 1].v]), stops[si].v, stops[si + 1].v));
                }
              }
              if (isForward(co)) {
                for (let si = 0; si < subs.length; si++) nextRing.push(subs[si]);
              } else {
                for (let si = subs.length - 1; si >= 0; si--) {
                  nextRing.push({ edge: subs[si].edge, edgeIndex: -1, sense: flipSense(subs[si].sense), index: subs[si].index });
                }
              }
            }
            ls[li] = nextRing;
          }
        }
        return didSplit;
      };
      const openVertList = [...openVerts];
      splitOpenEdgesAtTol(curveSnapTol, preUse, openVertList);
      // Grazing-tangency fallback (#6039): if any 1-use open edges remain after the strict curveSnapTol pass,
      // retry T-junction splitting ONLY on those remaining 1-use edges up to marchTol (clamped to 25% chord).
      if (marchTol > curveSnapTol) {
        const postUse = new Int32Array(edges.length);
        for (let pi = 0; pi < loops.length; pi++) {
          for (let li = 0; li < loops[pi].length; li++) {
            const ring = loops[pi][li];
            for (let ki = 0; ki < ring.length; ki++) postUse[ring[ki].index]++;
          }
        }
        const remOpenVerts = new Set<number>();
        for (let ei = 0; ei < postUse.length; ei++) {
          if (postUse[ei] === 1) { remOpenVerts.add(edges[ei].v[0]); remOpenVerts.add(edges[ei].v[1]); }
        }
        if (remOpenVerts.size > 0) {
          splitOpenEdgesAtTol(marchTol, postUse, [...remOpenVerts]);
        }
      }
    }
  }
  if (nonManifold === 'split') splitTouchingEdges(loops, edges, id, pieces.length);
  // Vertices: one per disc of faces around a point in solid/split modes; shared geometric vertex in `keep` mode (#9).
  const vSlots = edges.length * 2;
  const vparent = new Int32Array(vSlots);
  for (let i = 0; i < vSlots; i++) vparent[i] = i;
  const vfind = (x: number): number => { while (vparent[x] !== x) x = vparent[x] = vparent[vparent[x]]; return x; };
  const slotOf = (p: number, e: number): number => (p === edges[e].v[0] ? (e << 1) : (e << 1) | 1);
  if (!keepNonManifold) {
    for (let pi = 0; pi < loops.length; pi++) {
      const ls = loops[pi];
      for (let li = 0; li < ls.length; li++) {
        const ring = ls[li], rLen = ring.length;
        for (let k = 0; k < rLen; k++) {
          const u = ring[k], n = ring[k + 1 < rLen ? k + 1 : 0];
          const uIdx = u.index, nIdx = n.index;
          const uv = edges[uIdx].v, nv = edges[nIdx].v;
          const slotA = u.sense === 'forward' && uv[1] !== uv[0] ? (uIdx << 1) | 1 : (uIdx << 1);
          const slotB = n.sense === 'forward' || nv[1] === nv[0] ? (nIdx << 1) : (nIdx << 1) | 1;
          const ra = vfind(slotA), rb = vfind(slotB);
          if (ra !== rb) vparent[ra] = rb;
        }
      }
    }
  }
  const entityTol = Math.max(tol, inputTol);
  const vertexSlotIdx = new Int32Array(keepNonManifold ? P.length : vSlots).fill(-1);
  const pointVertexCount = new Uint8Array(P.length);
  let hasMultiDiscPoint = false;
  const vertexList: { id: string; point: P3; tolerance: number }[] = [];
  const vertexPIdx: number[] = [];
  const vertexAtIdx = (p: number, e: number): number => {
    const r = keepNonManifold ? p : vfind(slotOf(p, e));
    let vi = vertexSlotIdx[r];
    if (vi < 0) {
      vi = vertexList.length;
      vertexSlotIdx[r] = vi;
      const pt = P[p];
      vertexList.push({ id: `${id}_v${vi}`, point: [pt[0], pt[1], pt[2]], tolerance: entityTol });
      vertexPIdx.push(p);
      if (pointVertexCount[p] > 0) hasMultiDiscPoint = true;
      else pointVertexCount[p] = 1;
    }
    return vi;
  };
  // Every edge is used once in each direction (or 2k balanced uses in `keep` mode).
  const edgeLen = edges.length;
  const useCount = new Int32Array(edgeLen);
  const fwdCount = new Int32Array(edgeLen);
  const revCount = new Int32Array(edgeLen);
  const usePiece0 = new Int32Array(edgeLen), usePiece1 = new Int32Array(edgeLen);
  const useSense0 = new Int8Array(edgeLen), useSense1 = new Int8Array(edgeLen);
  for (let pi = 0; pi < loops.length; pi++) {
    const ls = loops[pi];
    for (let li = 0; li < ls.length; li++) {
      const ring = ls[li];
      for (let k = 0; k < ring.length; k++) {
        const u = ring[k], idx = u.index, cnt = useCount[idx], sgn = senseSign(u.sense);
        if (cnt === 0) { usePiece0[idx] = pi; useSense0[idx] = sgn; }
        else if (cnt === 1) { usePiece1[idx] = pi; useSense1[idx] = sgn; }
        useCount[idx] = cnt + 1;
        if (sgn > 0) fwdCount[idx]++; else revCount[idx]++;
      }
    }
  }
  if (!keepNonManifold && !sheetMode) {
    collapsed += collapseThinLensEdges(edges, loops, useCount, usePiece0, usePiece1, useSense0, useSense1, fwdCount, revCount, e => edgeCurveOf(edges[e]), 2 * Math.max(curveSnapTol, inputTol));
    collapsed += collapseSameSurfaceSeamLenses(
      pieces,
      frozenAt,
      edges,
      loops,
      useCount,
      usePiece0,
      usePiece1,
      useSense0,
      useSense1,
      fwdCount,
      revCount,
      droppedSpurPieces,
      extendedSurfaces,
      e => edgeCurveOf(edges[e]),
      Math.max(tol, inputTol),
      pi => {
        const z = frozenAt[pi];
        if (z) return { surface: z.face.surface as Surface, sense: z.face.sense };
        const s = pieces[pi].face.surf;
        return s.kind === 'nurbs' ? { surface: s.S, sense: s.sense * pieces[pi].out > 0 ? 'forward' : 'reversed' } : null;
      },
    );
  }
  let hasNonManifoldEdge = false;
  for (let e = 0; e < edgeLen; e++) {
    const cnt = useCount[e];
    if (cnt === 0) continue;
    if (keepNonManifold) {
      if (cnt < 2 || cnt % 2 !== 0 || fwdCount[e] !== revCount[e]) {
        throw new StitchIncidenceError(`analytic Boolean: the result has an open or unbalanced edge (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses: fwd ${fwdCount[e]}, rev ${revCount[e]})`);
      }
      if (cnt > 2) hasNonManifoldEdge = true;
    } else if (sheetMode) {
      if (cnt > 2 || (cnt === 2 && useSense0[e] === useSense1[e])) {
        throw new StitchIncidenceError(`analytic Boolean: the result is not a manifold sheet (edge ${e} from ${P[edges[e].v[0]].map(x => +x.toFixed(4))} to ${P[edges[e].v[1]].map(x => +x.toFixed(4))} has ${cnt} uses)`);
      }
    } else if (cnt !== 2 || useSense0[e] === useSense1[e]) {
      const p0 = P[edges[e].v[0]], p1 = P[edges[e].v[1]];
      const mid: [number, number, number] = midpoint3(p0, p1);
      const p0Str = p0.map(x => +x.toFixed(4));
      const p1Str = p1.map(x => +x.toFixed(4));
      if (cnt === 1) {
        throw new StitchIncidenceError(
          `analytic Boolean: the result is not a manifold solid (open edge ${e} from ${p0Str} to ${p1Str} has 1 use)`,
          makeDiagnostic('STITCH_OPEN_EDGE', undefined, undefined, 1, 2, 'count', mid, { edgeIndex: e, useCount: 1 }),
        );
      }
      if (cnt === 2) {
        throw new StitchIncidenceError(
          `analytic Boolean: the result is not a manifold solid (same-sense edge ${e} from ${p0Str} to ${p1Str} has 2 uses with identical orientation)`,
          makeDiagnostic('STITCH_SAME_SENSE_EDGE', undefined, undefined, 2, 2, 'count', mid, { edgeIndex: e, useCount: 2, sense: useSense0[e] }),
        );
      }
      throw new StitchIncidenceError(
        `analytic Boolean: the result is not a manifold solid (edge ${e} from ${p0Str} to ${p1Str} has ${cnt} uses; the inputs touch along an edge or at a vertex)`,
        nonManifoldContactDiagnostic('non-manifold-edge-pinch', mid),
      );
    }
  }
  // Shells by connectivity, signed volume by the divergence theorem (exact on these pieces).
  const root = new Int32Array(pieces.length);
  for (let i = 0; i < pieces.length; i++) root[i] = i;
  const find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (let e = 0; e < edgeLen; e++) if (useCount[e] === 2) root[find(usePiece0[e])] = find(usePiece1[e]);
  const volume = (pi: number) => {
    const p = pieces[pi], z = frozenAt[pi];
    const cachedMeta = z && p.out === 1 ? frozenFaceCache.get(z.face) : undefined;
    const validMeta = cachedMeta && cachedMeta.tol === tol ? cachedMeta : undefined;
    if (validMeta?.signedVol !== undefined) return validMeta.signedVol;
    const s = p.face.surf, region = p.region;
    let computed: number;
    if (s.kind === 'plane') computed = dot(s.n, s.o) * regionArea(region) / 3;
    else if (s.kind === 'nurbs') {
      // Tetrahedra from the origin over the piece triangulated in its domain (the shell's sign and size).
      const sample = (r: readonly CurveSegment2[]) => r.flatMap(g => Array.from({ length: 16 }, (_, k) => segAtAny(g, k / 16)));
      let outer = sample(region.outer), holes = region.holes.map(sample);
      let area = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; area += a[0] * b[1] - b[0] * a[1]; }
      const flip = area < 0; if (flip) { outer = outer.slice().reverse(); holes = holes.map(h => h.slice().reverse()); }
      const pts = outer.concat(holes.flat()).map(q => to3(p.face, q)); let v = 0;
      for (const [a, b, c] of triangulatePinched(outer, holes, tol)) v += dot(pts[a], cross(pts[b], pts[c])) / 6;
      computed = flip ? -v : v;
    } else {
      // ∫ x·n dA over the piece by Green's theorem in (U, V): ∮ F(U) dV for lines, arcs, and parametric curves.
      const cperpA = dot(s.c, s.e1), cperpB = dot(s.c, s.e2);
      const F = (U: number) => { const th = U / (s.s * s.r); return s.s * s.r * (cperpA * Math.sin(th) - cperpB * Math.cos(th)) + s.r * U; };
      const G = (U: number) => { const th = U / (s.s * s.r); return s.r * s.r * (-cperpA * Math.cos(th) - cperpB * Math.sin(th)) + 0.5 * s.r * U * U; };
      let acc = 0;
      for (const ring of [region.outer, ...region.holes]) for (const g of ring) {
        if (g.kind === 'line') {
          const dv = g.b[1] - g.a[1];
          if (dv === 0) continue;
          const du = g.b[0] - g.a[0];
          if (Math.abs(du) <= 1e-12 * Math.max(1, s.r)) acc += F(0.5 * (g.a[0] + g.b[0])) * dv;
          else if (Math.abs(du) >= 1e-3 * s.r) acc += (dv / du) * (G(g.b[0]) - G(g.a[0]));
          else {
            for (let qi = 0; qi < 3; qi++) acc += F(g.a[0] + du * GL3_U[qi]) * dv * GL3_W[qi];
          }
        } else if (g.kind === 'curve' && g.f.into) {
          // Fast 4-piece × 8-point Gauss divergence integral for shell sign/volume (exact to <1e-12 on smooth curves).
          const fInto = g.f.into, gt0 = g.t0, gdt = g.t1 - gt0;
          const piecesN = 4, h = 1e-6;
          for (let k = 0; k < piecesN; k++) {
            for (let gi = 0; gi < VOL_GL8.length; gi++) {
              const u = (k + VOL_GL8[gi][0]) / piecesN;
              const ua = u > h ? u - h : 0, ub = u + h < 1 ? u + h : 1;
              fInto(gt0 + gdt * u, _volP);
              fInto(gt0 + gdt * ua, _volA);
              fInto(gt0 + gdt * ub, _volB);
              acc += F(_volP[0]) * ((_volB[1] - _volA[1]) / (ub - ua)) * VOL_GL8[gi][1] / piecesN;
            }
          }
        } else {
          acc += segIntegral(g, (x, dx) => F(x[0]) * dx[1]);
        }
      }
      computed = s.s * acc / 3;
    }
    if (validMeta) validMeta.signedVol = computed;
    return computed;
  };
  const pieceRegionLength = (pi: number): number => {
    const z = frozenAt[pi];
    const cachedMeta = z ? frozenFaceCache.get(z.face) : undefined;
    const validMeta = cachedMeta && cachedMeta.tol === tol ? cachedMeta : undefined;
    if (validMeta?.regLen !== undefined) return validMeta.regLen;
    const rl = regionLength(pieces[pi].region);
    if (validMeta) validMeta.regLen = rl;
    return rl;
  };
  const shells = new Map<number, number[]>();
  for (let i = 0; i < pieces.length; i++) {
    if (droppedSpurPieces.has(i)) continue;
    const r = find(i), list = shells.get(r);
    if (list) list.push(i); else shells.set(r, [i]);
  }
  // Drop detached 0-volume degenerate 1-face spur shells (#4368) when real shells exist.
  if (!sheetMode && shells.size > 1) {
    const spurRoots: number[] = [];
    for (const [root, members] of shells) {
      if (members.length !== 1) continue;
      const pi = members[0];
      const fl = loops[pi];
      const allSpurLoops = fl.length > 0 && fl.every(
        ring => ring.length === 2 && ring[0].index === ring[1].index && ring[0].sense !== ring[1].sense,
      );
      if (!allSpurLoops) continue;
      const sk = pieces[pi].face.surf.kind;
      if (sk !== 'nurbs' || Math.abs(volume(pi)) <= Math.max(1e-9, tol * tol * tol)) {
        spurRoots.push(root);
      }
    }
    if (spurRoots.length > 0 && spurRoots.length < shells.size) {
      for (const root of spurRoots) {
        for (const pi of shells.get(root)!) droppedSpurPieces.add(pi);
        shells.delete(root);
      }
    }
  }
  const asFaces = (members: number[]): GFace[] => members.map(i => faceViewOf(pieces[i]));
  const shellIndexCache = new Map<number[], { faces: GFace[]; bvh: Bvh3 }>();
  const shellIndex = (members: number[]) => {
    let entry = shellIndexCache.get(members);
    if (!entry) { const faces = asFaces(members); entry = { faces, bvh: buildFaceBvh(faces) }; shellIndexCache.set(members, entry); }
    return entry;
  };
  let maxReachSq = 1;
  for (let i = 0; i < P.length; i++) {
    const x = P[i], r2 = x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
    if (r2 > maxReachSq) maxReachSq = r2;
  }
  const reach = maxReachSq > 1 ? Math.sqrt(maxReachSq) : 1;
  interface ShellGroup { readonly members: number[]; volume: number; unsure: boolean; readonly getVolume?: () => number }
  const groups: ShellGroup[] = sheetMode ? [] : [...shells.values()].map(m => {
    let hasNurbs = false;
    for (let k = 0; k < m.length; k++) {
      if (pieces[m[k]].face.surf.kind === 'nurbs') { hasNurbs = true; break; }
    }
    if (!hasNurbs) {
      let v = 0, totalLen = 0;
      for (let k = 0; k < m.length; k++) {
        const idx = m[k];
        v += volume(idx);
        totalLen += pieceRegionLength(idx);
      }
      return { members: m, volume: v, unsure: Math.abs(v) <= tol * reach * totalLen };
    }
    const { faces, bvh } = shellIndex(m), voters = m.filter((_, k) => k % Math.max(1, Math.floor(m.length / 7)) === 0).slice(0, 7);
    const votes = voters.reduce((acc, i) => { const p = pieces[i], x = p.key, n = normalOut(Object.assign({}, p.face, { out: p.out }), x); return acc + (classify(addScaled(x, n, broadPhasePadTol), null, faces, tols, bvh) === 'in' ? 1 : -1); }, 0);
    let cachedVol: number | undefined;
    const rawVol = () => cachedVol ?? (cachedVol = m.reduce((acc, i) => acc + volume(i), 0));
    const inward = votes > 0 || (votes === 0 && rawVol() < 0);
    const sign = inward ? -1 : 1;
    return { members: m, volume: sign * tol, unsure: false, getVolume: () => sign * Math.max(Math.abs(rawVol()), tol) };
  });
  const shellContainsPiece = (pi: number, idx: { faces: readonly GFace[]; bvh: Bvh3 }): boolean => {
    const p = pieces[pi];
    try { return classify(p.key, null, idx.faces, tols, idx.bvh) === 'in'; }
    catch (e) {
      if (!(e instanceof DegenerateRays)) throw e;
      return clearWhere(p.face, p.region, idx.faces, tols, idx.bvh) === 'in';
    }
  };
  // A shell without a sure sign is a cavity when an odd number of the other shells enclose it, else an outer one.
  for (const g of groups) {
    if (!g.unsure) continue;
    const depth = groups.filter(o => { if (o === g) return false; return shellContainsPiece(g.members[0], shellIndex(o.members)); }).length;
    g.volume = (depth % 2 ? -1 : 1) * Math.max(Math.abs(g.volume), tol * tol * tol);
  }
  const volumeOfGroup = (g: ShellGroup) => g.getVolume ? g.getVolume() : g.volume;
  const bodies = groups.filter(g => g.volume > 0).map(g => ({ outer: g, cavities: [] as ShellGroup[] }));
  for (const c of groups.filter(g => g.volume <= 0)) {
    let best = -1;
    bodies.forEach((bd, k) => { if (shellContainsPiece(c.members[0], shellIndex(bd.outer.members)) && (best < 0 || volumeOfGroup(bd.outer) < volumeOfGroup(bodies[best].outer))) best = k; });
    if (best < 0) throw new BrepError('TOPOLOGY', 'analytic Boolean: a cavity lies in no outer shell');
    bodies[best].cavities.push(c);
  }
  // Names: the piece's face name (numbered canonically by edge bbox centre, falling back to key on ties); edges by their two faces.
  const edgeCurves: Curve[] = new Array(edges.length);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    edgeCurves[i] = e.curve
      ? { kind: e.curve.kind, id: e.id, degree: e.curve.degree, knots: e.curve.knots, controlPoints: e.curve.controlPoints, weights: e.curve.weights }
      : nurbs(e.k!, e.id, P[e.v[0]], P[e.v[1]], fitTol, edgeFitTolerance !== undefined, vertexMergeTol);
  }
  let primaryNamedCertA: Brep | null = null;
  for (let pi = 0; pi < pieces.length; pi++) {
    const z = frozenAt[pi];
    if (z && pieces[pi].face.solid === 0 && isHoleOperandCertified(z.brep) && frozenEdgeIdx.has(z.brep)) {
      primaryNamedCertA = z.brep;
      break;
    }
  }
  const certAMarchTolMatches = primaryNamedCertA !== null && (() => {
    const m = getCertifiedBooleanBrepMetrics(primaryNamedCertA);
    return m !== undefined && booleanTolerancesMM(m.scaleMM).marchTol === marchTol;
  })();
  const pieceCenters: (P3 | undefined)[] = new Array(pieces.length);
  const centerAt = (pi: number): P3 => {
    let c = pieceCenters[pi];
    if (c) return c;
    let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
    const faceLoops = loops[pi];
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeCurves[ring[ui].index].controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const q = cps[ci];
          if (q[0] < lo0) lo0 = q[0]; if (q[0] > hi0) hi0 = q[0];
          if (q[1] < lo1) lo1 = q[1]; if (q[1] > hi1) hi1 = q[1];
          if (q[2] < lo2) lo2 = q[2]; if (q[2] > hi2) hi2 = q[2];
        }
      }
    }
    c = lo0 <= hi0 ? [(lo0 + hi0) * 0.5, (lo1 + hi1) * 0.5, (lo2 + hi2) * 0.5] : pieces[pi].key;
    pieceCenters[pi] = c;
    return c;
  };
  const keyAt = (pi: number): P3 => pieces[pi].key;
  const fallbackByKey = (group: readonly number[]) => clusterSortAxis(group, keyAt, 0, marchTol);
  const faceNames: string[] = new Array(pieces.length);
  const firstFaceByName = new Map<string, number>();
  let multiFaceByName: Map<string, number[]> | null = null;
  for (let i = 0; i < pieces.length; i++) {
    const n = pieces[i].face.name ?? `${id}.face`;
    const first = firstFaceByName.get(n);
    if (first === undefined) {
      firstFaceByName.set(n, i);
      faceNames[i] = n;
    } else {
      if (!multiFaceByName) multiFaceByName = new Map();
      let list = multiFaceByName.get(n);
      if (!list) {
        list = [first, i];
        multiFaceByName.set(n, list);
      } else {
        list.push(i);
      }
    }
  }
  if (multiFaceByName) {
    for (const [n, list] of multiFaceByName) {
      if (certAMarchTolMatches && list.length <= 32) {
        const prefixLen = n.length + 1;
        let seenMask = 0;
        let canKeepFrozenNumbers = true;
        for (let li = 0; li < list.length; li++) {
          const pi = list[li];
          const z = frozenAt[pi];
          const origName = z?.face.name;
          if (!z || z.brep !== primaryNamedCertA || pieces[pi].face.solid !== 0 || !origName || origName.length <= prefixLen || origName.charCodeAt(n.length) !== 35 || !origName.startsWith(n)) {
            canKeepFrozenNumbers = false;
            break;
          }
          let num = 0;
          for (let ci = prefixLen; ci < origName.length; ci++) {
            const cc = origName.charCodeAt(ci) - 48;
            if (cc < 0 || cc > 9) { num = 0; break; }
            num = num * 10 + cc;
          }
          if (num < 1 || num > list.length) { canKeepFrozenNumbers = false; break; }
          const bit = 1 << (num - 1);
          if (seenMask & bit) { canKeepFrozenNumbers = false; break; }
          seenMask |= bit;
        }
        if (canKeepFrozenNumbers) {
          for (let li = 0; li < list.length; li++) {
            const pi = list[li];
            faceNames[pi] = frozenAt[pi]!.face.name!;
          }
          continue;
        }
      }
      clusterSortAxis(list, centerAt, 0, marchTol, fallbackByKey).forEach((i, k) => { faceNames[i] = `${n}#${k + 1}`; });
    }
  }
  if (names) names.forEach((n, i) => { if (n !== undefined) faceNames[i] = n; });
  const baseEdgeTol = Math.max(tol, inputTol);
  const lensTolCap = Math.max(marchTol, 2 * Math.max(curveSnapTol, inputTol));
  const edgeV0Idx = new Int32Array(edges.length);
  const edgeV1Idx = new Int32Array(edges.length);
  let pieceKeptExactNameFromA: Uint8Array | null = null;
  if (primaryNamedCertA !== null && !names) {
    pieceKeptExactNameFromA = new Uint8Array(pieces.length);
    for (let pi = 0; pi < pieces.length; pi++) {
      const gf = pieces[pi].face;
      if (gf.solid !== 0 || gf.srcIdx === undefined) continue;
      const srcF = primaryNamedCertA.faces[gf.srcIdx];
      if (srcF?.name !== undefined && srcF.name === faceNames[pi]) pieceKeptExactNameFromA[pi] = 1;
    }
  }
  const canKeepCertAEdgeName = pieceKeptExactNameFromA ? new Uint8Array(edges.length) : null;
  const edgeList = edges.map((e, i) => {
    let edgeName = '';
    let edgeTolerance: number | undefined;
    if (useCount[i] === 2) {
      const p0 = usePiece0[i], p1 = usePiece1[i];
      const n0 = faceNames[p0], n1 = faceNames[p1];
      const baseName = n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
      const srcName = e.srcEdge?.name;
      let srcMatchesLiveFaces = false;
      if (srcName !== undefined) {
        if (srcName === baseName) {
          srcMatchesLiveFaces = true;
        } else if (srcName.length > baseName.length + 1 && srcName.charCodeAt(baseName.length) === 35 && srcName.startsWith(baseName)) {
          let allDigits = true;
          for (let ci = baseName.length + 1; ci < srcName.length; ci++) {
            const cc = srcName.charCodeAt(ci);
            if (cc < 48 || cc > 57) { allDigits = false; break; }
          }
          srcMatchesLiveFaces = allDigits;
        }
      }
      if (
        canKeepCertAEdgeName !== null &&
        e.by === -1 &&
        srcName &&
        srcMatchesLiveFaces &&
        !collapsedLensEdges.has(i) &&
        pieceKeptExactNameFromA![p0] &&
        pieceKeptExactNameFromA![p1]
      ) {
        edgeName = srcName;
        canKeepCertAEdgeName[i] = 1;
      } else {
        edgeName = baseName;
        if (collapsedLensEdges.has(i)) {
          // Record true tolerant-edge gap (bounded by lensTolCap) when a degenerate lens collapsed onto this edge (#5290).
          const ev = curveEvaluator(edgeCurves[i]);
          const [t0, t1] = curveDomain(edgeCurves[i]);
          const f0 = pieces[p0].face, f1 = pieces[p1].face;
          let maxGap = 0;
          for (let s = 0; s <= 8; s++) {
            const pt = ev(t0 + (t1 - t0) * (s / 8));
            const g0 = offSurface(f0, pt, lensTolCap), g1 = offSurface(f1, pt, lensTolCap);
            if (g0 > maxGap) maxGap = g0;
            if (g1 > maxGap) maxGap = g1;
          }
          if (maxGap > 10 * baseEdgeTol && maxGap <= lensTolCap) edgeTolerance = clamp(maxGap / 8, baseEdgeTol, lensTolCap);
        }
      }
    } else if (useCount[i] === 1) {
      edgeName = faceNames[usePiece0[i]];
    }
    const v0i = vertexAtIdx(e.v[0], i), v1i = vertexAtIdx(e.v[1], i);
    edgeV0Idx[i] = v0i;
    edgeV1Idx[i] = v1i;
    return {
      id: e.id,
      curve: edgeCurves[i],
      vertices: [vertexList[v0i].id, vertexList[v1i].id] as [string, string],
      tolerance: edgeTolerance !== undefined ? Math.max(entityTol, edgeTolerance) : entityTol,
      name: edgeName,
    };
  });
  if (canKeepCertAEdgeName !== null && primaryNamedCertA !== null) {
    const stripEdgeMult = (nm: string): string => {
      const bar = nm.indexOf('|');
      if (bar > 0) {
        const h = nm.lastIndexOf('#');
        if (h > bar + 1) {
          let allDigits = h + 1 < nm.length;
          for (let c = h + 1; c < nm.length; c++) {
            const cc = nm.charCodeAt(c);
            if (cc < 48 || cc > 57) { allDigits = false; break; }
          }
          if (allDigits) {
            const segBNoHash = nm.slice(bar + 1, h);
            // Distinguish trailing edge-multiplicity `#k` from split-face `#k` (e.g. `plate.top|h_0.wall#1`):
            // if `segBNoHash` is itself a face name on `primaryNamedCertA` or `faceNames`, `#k` is edge multiplicity;
            // conservatively also include both `nm` and `nm.slice(0, h)` in `dirtyBases` so neither can ever be missed!
            void segBNoHash;
            return nm.slice(0, h);
          }
        }
      } else {
        const h = nm.lastIndexOf('#');
        if (h > 0) return nm.slice(0, h);
      }
      return nm;
    };
    const dirtyBases = new Set<string>();
    const feArr = frozenEdgeIdx.get(primaryNamedCertA)!;
    const aEdges = primaryNamedCertA.edges;
    for (let k = 0; k < aEdges.length; k++) {
      const outIdx = feArr[k];
      if (outIdx < 0 || !canKeepCertAEdgeName[outIdx]) {
        const nm = aEdges[k].name;
        if (nm) {
          dirtyBases.add(nm);
          const stripped = stripEdgeMult(nm);
          if (stripped !== nm) dirtyBases.add(stripped);
        }
      }
    }
    const activeEdgeSubset: (typeof edgeList)[number][] = [];
    for (let i = 0; i < edgeList.length; i++) {
      if (useCount[i] === 0) continue;
      if (!canKeepCertAEdgeName[i]) {
        const nm = edgeList[i].name!;
        dirtyBases.add(nm);
        activeEdgeSubset.push(edgeList[i]);
      }
    }
    if (dirtyBases.size > 0) {
      const dirtyFaceAtoms = new Set<string>();
      for (const db of dirtyBases) {
        const bar = db.indexOf('|');
        if (bar > 0) {
          dirtyFaceAtoms.add(db.slice(0, bar));
          dirtyFaceAtoms.add(db.slice(bar + 1));
        } else {
          dirtyFaceAtoms.add(db);
        }
      }
      const pieceInDirtyAtoms = new Uint8Array(pieces.length);
      for (let pi = 0; pi < pieces.length; pi++) {
        if (dirtyFaceAtoms.has(faceNames[pi])) pieceInDirtyAtoms[pi] = 1;
      }
      for (let i = 0; i < edgeList.length; i++) {
        if (!canKeepCertAEdgeName[i]) continue;
        const p0 = usePiece0[i], p1 = usePiece1[i];
        if (!pieceInDirtyAtoms[p0] || !pieceInDirtyAtoms[p1]) continue;
        const n0 = faceNames[p0], n1 = faceNames[p1];
        const base = n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
        if (dirtyBases.has(base)) {
          edgeList[i].name = base;
          activeEdgeSubset.push(edgeList[i]);
        }
      }
    }
    if (activeEdgeSubset.length > 0) nameEdges(activeEdgeSubset);
  } else {
    nameEdges(edgeList);
  }
  let hadPinchedFace = false;
  if (vertexMergeTol > 0) {
    // By PointSet3(vertexMergeTol)'s invariant, two distinct entries in P always lie > vertexMergeTol apart,
    // so two distinct vertexList entries lie within vertexMergeTol iff they share the same PointSet3 index p.
    const seenVertStamp = new Int32Array(vertexList.length);
    const seenPointStamp = new Int32Array(P.length);
    let stamp = 0;
    for (let pi = 0; pi < loops.length; pi++) {
      if (frozenAt[pi] || pieces[pi].face.surf.kind !== 'plane') continue;
      stamp++;
      const ls = loops[pi];
      let pinchedAt: P3 | null = null;
      outerPinch: for (let r = 0; r < ls.length; r++) {
        const ring = ls[r];
        for (let i = 0; i < ring.length; i++) {
          const u = ring[i];
          const vi = isForward(u) ? edgeV0Idx[u.index] : edgeV1Idx[u.index];
          if (seenVertStamp[vi] === stamp) continue;
          seenVertStamp[vi] = stamp;
          const pIdx = vertexPIdx[vi];
          if (seenPointStamp[pIdx] === stamp) {
            pinchedAt = P[pIdx];
            break outerPinch;
          }
          seenPointStamp[pIdx] = stamp;
        }
      }
      if (pinchedAt) {
        if (keepNonManifold) { hadPinchedFace = true; }
        else brepGeometry(`analytic Boolean: the result touches itself at (${pinchedAt.map(x => +x.toFixed(4))}): a face's boundary passes that point twice; the inputs touch along a line there`);
      }
    }
  } else {
    const vertexPoints = new Map<string, P3>();
    for (let vi = 0; vi < vertexList.length; vi++) vertexPoints.set(vertexList[vi].id, vertexList[vi].point);
    loops.forEach((ls, pi) => {
      if (!frozenAt[pi] && pieces[pi].face.surf.kind === 'plane') {
        const at = twicePassed(ls, edgeList, vertexPoints, vertexMergeTol);
        if (at) {
          if (keepNonManifold) { hadPinchedFace = true; }
          else brepGeometry(`analytic Boolean: the result touches itself at (${at.map(x => +x.toFixed(4))}): a face's boundary passes that point twice; the inputs touch along a line there`);
        }
      }
    });
  }
  const surface = (pi: number): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const ext = extendedSurfaces.get(pi);
    if (ext) return { surface: { ...ext.surface, id: `${id}_s${pi}` }, sense: ext.sense };
    const p = pieces[pi], s = p.face.surf, z = frozenAt[pi];
    if (z) {
      const s0 = z.face.surface as Surface;
      return {
        surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: s0.degreeU, degreeV: s0.degreeV, knotsU: s0.knotsU, knotsV: s0.knotsV, controlPoints: s0.controlPoints, weights: s0.weights },
        sense: z.face.sense,
      };
    }
    if (s.kind === 'nurbs') return { surface: s.S, sense: s.sense * p.out > 0 ? 'forward' : 'reversed' };
    // (A plane or cylinder piece is spanned over its edges' control points in its own coordinates.)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const faceLoops = loops[pi];
    if (s.kind === 'plane') {
      const ox = s.o[0], oy = s.o[1], oz = s.o[2];
      const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
      const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
      const nSpanLoops = p.face.nativeRulings?.length ? faceLoops.length : Math.min(1, faceLoops.length);
      for (let li = 0; li < nSpanLoops; li++) {
        const ring = faceLoops[li];
        for (let ui = 0; ui < ring.length; ui++) {
          const cps = edgeList[ring[ui].index].curve.controlPoints;
          for (let ci = 0; ci < cps.length; ci++) {
            const x = cps[ci], dx = x[0] - ox, dy = x[1] - oy, dz = x[2] - oz;
            const u = dx * e1x + dy * e1y + dz * e1z, v = dx * e2x + dy * e2y + dz * e2z;
            if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
          }
        }
      }
      const at = (u: number, v: number) => to3(p.face, [u, v]), pad = tol;
      // ∂S/∂u × ∂S/∂v = e1 × e2 = n.
      return { surface: bilinearSurface(`${id}_s${pi}`, at(u0 - pad, v0 - pad), at(u0 - pad, v1 + pad), at(u1 + pad, v0 - pad), at(u1 + pad, v1 + pad)), sense: p.out > 0 ? 'forward' : 'reversed' };
    }
    const cx = s.c[0], cy = s.c[1], cz = s.c[2];
    const ax = s.a[0], ay = s.a[1], az = s.a[2];
    const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
    const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
    const sr = s.s * s.r, ref = s.ref;
    const angleOf = (x: readonly number[]): number => {
      const dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
      return Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
    };
    for (let li = 0; li < faceLoops.length; li++) {
      const ring = faceLoops[li];
      for (let ui = 0; ui < ring.length; ui++) {
        const cps = edgeList[ring[ui].index].curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          const x = cps[ci], dx = x[0] - cx, dy = x[1] - cy, dz = x[2] - cz;
          const th = Math.atan2(dx * e2x + dy * e2y + dz * e2z, dx * e1x + dy * e1y + dz * e1z);
          const u = sr * (ref + wrap(th - ref)), v = dx * ax + dy * ay + dz * az;
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
      }
    }
    // An arc of the cylinder from the smallest to the largest θ (CCW about a) extruded along a: ∂u × ∂v is radial.
    const th0 = Math.min(u0, u1) / (s.s * s.r), th1 = Math.max(u0, u1) / (s.s * s.r);
    let lo = Math.min(th0, th1), hi = Math.max(th0, th1);
    if (faceLoops.length > 0 && faceLoops[0].length > 0) {
      const unwrapRing = (ring: readonly (typeof faceLoops)[number][number][], seedTh: number | null): { lo: number; hi: number; delta: number } | null => {
        let curTh: number | null = null;
        let firstTh = 0;
        let rLo = Infinity, rHi = -Infinity;
        for (let ui = 0; ui < ring.length; ui++) {
          const use = ring[ui];
          const curve = edgeList[use.index].curve;
          const cps = curve.controlPoints;
          const [t0, t1] = curveDomain(curve);
          const ev = curve.degree > 1 ? curveEvaluator(curve) : null;
          const nSamp = ev ? clamp(cps.length, 8, 32) : Math.max(1, cps.length - 1);
          let edgeLo = Infinity, edgeHi = -Infinity;
          for (let k = 0; k <= nSamp; k++) {
            const frac = isForward(use) ? k / nSamp : 1 - k / nSamp;
            const pt = ev ? ev(t0 + (t1 - t0) * frac) : cps[Math.round(frac * (cps.length - 1))];
            const raw = angleOf(pt);
            if (curTh === null) {
              curTh = seedTh === null ? raw : seedTh + wrap(raw - seedTh);
              firstTh = curTh;
            } else {
              curTh += wrap(raw - curTh);
            }
            if (curTh < edgeLo) edgeLo = curTh;
            if (curTh > edgeHi) edgeHi = curTh;
            if (curTh < rLo) rLo = curTh;
            if (curTh > rHi) rHi = curTh;
          }
          if (curTh !== null) {
            const edgeMid = 0.5 * (edgeLo + edgeHi);
            for (let ci = 0; ci < cps.length; ci++) {
              const raw = angleOf(cps[ci]);
              const uTh = edgeMid + wrap(raw - edgeMid);
              if (uTh < rLo) rLo = uTh;
              if (uTh > rHi) rHi = uTh;
            }
          }
        }
        return curTh === null ? null : { lo: rLo, hi: rHi, delta: curTh - firstTh };
      };
      const outerSpan = unwrapRing(faceLoops[0], null);
      if (outerSpan && Math.abs(outerSpan.delta) < 1e-3 && outerSpan.hi - outerSpan.lo < TWO_PI - 1e-5) {
        let uLo = outerSpan.lo, uHi = outerSpan.hi;
        let ok = true;
        const mid = 0.5 * (uLo + uHi);
        for (let li = 1; li < faceLoops.length; li++) {
          const innerSpan = unwrapRing(faceLoops[li], mid);
          if (!innerSpan || Math.abs(innerSpan.delta) >= 1e-3) { ok = false; break; }
          if (innerSpan.lo < uLo) uLo = innerSpan.lo;
          if (innerSpan.hi > uHi) uHi = innerSpan.hi;
        }
        if (ok && uHi - uLo < TWO_PI - 1e-5 && uHi - uLo < hi - lo - 1e-5) {
          lo = uLo;
          hi = uHi;
        }
      }
    }
    const base: Curve3 = { kind: 'arc', c: addScaled(s.c, s.a, v0), n: s.a, r: s.r, u: unit(addScaled(scale(s.e1, Math.cos(lo)), s.e2, Math.sin(lo))), sweep: Math.max(hi - lo, 1e-9) };
    const curve = nurbs(base, `${id}_b${pi}`, arcAt(base, 0), arcAt(base, base.sweep));
    return { surface: makeSurface(`${id}_s${pi}`, curve.degree, 1, [...curve.knots], [0, 0, 1, 1], curve.controlPoints.map(q => [q, addScaled(q, s.a, v1 - v0)]), curve.weights.map(w => [w, w])), sense: s.s * p.out > 0 ? 'forward' : 'reversed' };
  };
  if (droppedSpurPieces.size > 0) {
    for (const pi of droppedSpurPieces) {
      for (const ring of loops[pi]) {
        for (const u of ring) useCount[u.index] = Math.max(0, useCount[u.index] - 1);
      }
    }
  }
  const usedEdges: (typeof edgeList)[number][] = [];
  const usedEdgePos = new Int32Array(edgeList.length).fill(-1);
  const usedVertMask = new Uint8Array(vertexList.length);
  for (let i = 0; i < edgeList.length; i++) {
    if (useCount[i] === 0) continue;
    usedEdgePos[i] = usedEdges.length;
    usedEdges.push(edgeList[i]);
    usedVertMask[edgeV0Idx[i]] = 1;
    usedVertMask[edgeV1Idx[i]] = 1;
  }
  const usedVerticesList: (typeof vertexList)[number][] = [];
  const usedVertPos = new Int32Array(vertexList.length).fill(-1);
  for (let vi = 0; vi < vertexList.length; vi++) {
    if (!usedVertMask[vi]) continue;
    usedVertPos[vi] = usedVerticesList.length;
    usedVerticesList.push(vertexList[vi]);
  }
  const edgeVertexIndices = new Int32Array(usedEdges.length * 2);
  let outEdgeAt = 0;
  for (let i = 0; i < edgeList.length; i++) {
    if (useCount[i] === 0) continue;
    edgeVertexIndices[outEdgeAt * 2] = usedVertPos[edgeV0Idx[i]];
    edgeVertexIndices[outEdgeAt * 2 + 1] = usedVertPos[edgeV1Idx[i]];
    outEdgeAt++;
  }
  const faceInput = (pi: number) => {
    const chart = surface(pi), inherited = pieces[pi].face.nativeRulings, z = frozenAt[pi];
    const analytic = z ? z.face.analytic : analyticDescriptorForPiece(pieces[pi].face.surf, pieces[pi].out, pieces[pi].face.analytic, chart.surface);
    const faceLoops = loops[pi];
    if (!inherited?.length) {
      const builtLoops: { kind: 'outer' | 'inner'; uses: (typeof faceLoops)[number] }[] = new Array(faceLoops.length);
      for (let li = 0; li < faceLoops.length; li++) {
        const uses2 = faceLoops[li];
        for (let ui = 0; ui < uses2.length; ui++) {
          const u = uses2[ui];
          u.edgeIndex = usedEdgePos[u.index];
        }
        builtLoops[li] = { kind: li === 0 ? 'outer' : 'inner', uses: uses2 };
      }
      return analytic
        ? { id: 'f' + pi, name: faceNames[pi], surface: chart.surface, sense: chart.sense, analytic, loops: builtLoops }
        : { id: 'f' + pi, name: faceNames[pi], surface: chart.surface, sense: chart.sense, loops: builtLoops };
    }
    const roundoff = 512 * Number.EPSILON * Math.max(1, geometryScaleMM(chart.surface.controlPoints.flat()));
    return { id: 'f' + pi, name: faceNames[pi], ...chart, ...(analytic ? { analytic } : {}), loops: faceLoops.map((uses2, li) => ({
      kind: li === 0 ? 'outer' as const : 'inner' as const,
      uses: uses2.map(u => {
        const edge = edgeList[u.index].curve;
        const edgeIndex = usedEdgePos[u.index];
        const pcurve = inherited.some(source => rulingDirection(edge, source.controlPoints, roundoff) !== undefined)
          ? cylinderRulingBinding(edge, chart.surface, roundoff) ?? planarRulingBinding(edge, chart.surface, roundoff) : undefined;
        return pcurve ? { edge: u.edge, edgeIndex, sense: u.sense, pcurve } : { edge: u.edge, edgeIndex, sense: u.sense };
      }),
    })) };
  };
  let builtBodies: { id: string; kind: 'solid' | 'general' | 'sheet'; shells: { id: string; closed: boolean; faces: ReturnType<typeof faceInput>[] }[] }[];
  if (sheetMode) {
    builtBodies = [{
      id: `${id}_body0`,
      kind: 'sheet',
      shells: [...shells.values()].map((members, si) => ({ id: 's' + si, closed: false, faces: members.map(faceInput) })),
    }];
  } else if (!keepNonManifold) {
    builtBodies = bodies.map((bd, k) => (brepSolidBody(`${id}_body${k}`, [bd.outer].concat(bd.cavities).map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })))));
  } else {
    // Group touching lumps (sharing any non-manifold edge or shared vertex) into one `'general'` body (#9).
    const bParent = Array.from({ length: bodies.length }, (_, i) => i);
    const bFind = (x: number): number => { while (bParent[x] !== x) x = bParent[x] = bParent[bParent[x]]; return x; };
    const bUnion = (x: number, y: number) => { const rx = bFind(x), ry = bFind(y); if (rx !== ry) bParent[rx] = ry; };
    const pieceBody = new Int32Array(pieces.length).fill(-1);
    bodies.forEach((bd, bi) => {
      for (const g of [bd.outer].concat(bd.cavities)) for (const pi of g.members) pieceBody[pi] = bi;
    });
    const edgeOwners = new Map<number, number>();
    const vertOwners = new Map<string, number>();
    for (let pi = 0; pi < loops.length; pi++) {
      const bi = pieceBody[pi];
      if (bi < 0) continue;
      for (const ring of loops[pi]) {
        for (const u of ring) {
          const prevE = edgeOwners.get(u.index);
          if (prevE !== undefined && prevE !== bi) bUnion(prevE, bi);
          else edgeOwners.set(u.index, bi);
          const ev = edgeList[u.index].vertices;
          for (let vk = 0; vk < 2; vk++) {
            const prevV = vertOwners.get(ev[vk]);
            if (prevV !== undefined && prevV !== bi) bUnion(prevV, bi);
            else vertOwners.set(ev[vk], bi);
          }
        }
      }
    }
    const grouped = new Map<number, number[]>();
    for (let bi = 0; bi < bodies.length; bi++) {
      const r = bFind(bi);
      appendToMapArray(grouped, r, bi);
    }
    let outIdx = 0;
    builtBodies = [];
    for (const members of grouped.values()) {
      const allShells: ShellGroup[] = [];
      for (const bi of members) allShells.push(bodies[bi].outer, ...bodies[bi].cavities);
      const isGeneral = members.length > 1 || hasNonManifoldEdge || hadPinchedFace;
      builtBodies.push({
        id: `${id}_body${outIdx++}`,
        kind: isGeneral ? 'general' : 'solid',
        shells: allShells.map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
      });
    }
  }
  const result = buildBrep({ source: { family: 'analytic-boolean', id },
    vertices: usedVerticesList,
    edges: usedEdges,
    bodies: builtBodies,
    tolerance: entityTol,
    edgeVertexIndices,
    uniqueIdsCertified: true,
    entitiesPreNormalized: true });
  let certifiedScope: BooleanCertifiedFrozenScope | undefined;
  if (!sheetMode && !keepNonManifold && frozen?.size) {
    const certifiedOperandCache = new Map<Brep, boolean>();
    const checkOperandCertified = (b: Brep): boolean => {
      let ok = certifiedOperandCache.get(b);
      if (ok === undefined) {
        ok = isCertifiedBooleanBrep(b);
        certifiedOperandCache.set(b, ok);
      }
      return ok;
    };
    const nOutFaces = result.faces.length, nOutEdges = result.edges.length;
    const frozenFaceOrigin = new Int8Array(nOutFaces).fill(-1);
    const subsetFaceOrigin = new Int8Array(nOutFaces).fill(-1);
    const preservedEdgeOrigin = new Int8Array(nOutEdges).fill(-1);
    const dirtyFaceIndices: number[] = [];
    const dirtyFacePieces: number[] = [];
    let hasFrozenA = false, hasFrozenB = false;
    let bA: Brep | null = null;
    let bB: Brep | null = null;
    let seenFaceA: Uint8Array | null = null;
    let seenFaceB: Uint8Array | null = null;
    let faceAt = 0;
    for (let bi = 0; bi < bodies.length; bi++) {
      const bd = bodies[bi];
      for (let si = 0; si <= bd.cavities.length; si++) {
        const members = (si === 0 ? bd.outer : bd.cavities[si - 1]).members;
        for (let mi = 0; mi < members.length; mi++) {
          const pi = members[mi];
          const fi = faceAt++;
          const outFace = result.faces[fi];
          if (!outFace || droppedSpurPieces.has(pi)) { dirtyFaceIndices.push(fi); dirtyFacePieces.push(pi); continue; }
          const z = frozenAt[pi];
          const gFace = pieces[pi].face;
          if (
            !z ||
            pieces[pi].out !== 1 ||
            !z.face.name ||
            outFace.name !== z.face.name ||
            gFace.srcIdx === undefined ||
            !checkOperandCertified(z.brep)
          ) {
            dirtyFaceIndices.push(fi);
            dirtyFacePieces.push(pi);
            continue;
          }
          const fl = loops[pi];
          let allEdgesPreserved = true;
          for (let li = 0; li < fl.length && allEdgesPreserved; li++) {
            const ring = fl[li];
            for (let ui = 0; ui < ring.length; ui++) {
              const eIdx = ring[ui].index;
              if (!edges[eIdx].curve || collapsedLensEdges.has(eIdx)) {
                allEdgesPreserved = false;
                break;
              }
            }
          }
          if (!allEdgesPreserved) { dirtyFaceIndices.push(fi); dirtyFacePieces.push(pi); continue; }
          const isA = gFace.solid === 0;
          const origin: 0 | 1 = isA ? 0 : 1;
          frozenFaceOrigin[fi] = origin;
          subsetFaceOrigin[fi] = origin;
          if (isA) {
            hasFrozenA = true;
            if (!bA) { bA = z.brep; seenFaceA = new Uint8Array(bA.faces.length); }
            if (z.brep === bA && seenFaceA) seenFaceA[gFace.srcIdx] = 1;
          } else {
            hasFrozenB = true;
            if (!bB) { bB = z.brep; seenFaceB = new Uint8Array(bB.faces.length); }
            if (z.brep === bB && seenFaceB) seenFaceB[gFace.srcIdx] = 1;
          }
          for (let li = 0; li < fl.length; li++) {
            const ring = fl[li];
            for (let ui = 0; ui < ring.length; ui++) {
              const eIdx = ring[ui].index;
              const pos = usedEdgePos[eIdx];
              const srcEdge = edges[eIdx].srcEdge;
              if (pos >= 0 && srcEdge?.name && usedEdges[pos].name === srcEdge.name) {
                preservedEdgeOrigin[pos] = origin;
              }
            }
          }
        }
      }
    }
    if (hasFrozenA || hasFrozenB) {
      const dirtyEdgeIndices: number[] = [];
      for (let ei = 0; ei < nOutEdges; ei++) {
        if (preservedEdgeOrigin[ei] < 0) dirtyEdgeIndices.push(ei);
      }
      let activeFacesA: Brep['faces'][number][] | undefined;
      let activeFaceIndicesA: number[] | undefined;
      let activeEdgesA: Brep['edges'][number][] | undefined;
      let activeEdgeIndicesA: number[] | undefined;
      if (hasFrozenA && bA !== null && seenFaceA !== null) {
        const curA: Brep = bA;
        const maskA: Uint8Array = seenFaceA;
        activeFacesA = [];
        activeFaceIndicesA = [];
        for (let k = 0; k < curA.faces.length; k++) {
          if (!maskA[k]) {
            activeFacesA.push(curA.faces[k]);
            activeFaceIndicesA.push(k);
          }
        }
        activeEdgesA = [];
        activeEdgeIndicesA = [];
        const feArrA = frozenEdgeIdx.get(curA);
        const feA = feArrA ? undefined : frozenEdge.get(curA);
        for (let k = 0; k < curA.edges.length; k++) {
          const eIn: Brep['edges'][number] = curA.edges[k];
          const eIdx: number = feArrA ? feArrA[k] : (feA?.get(eIn.id) ?? -1);
          const pos = eIdx >= 0 ? usedEdgePos[eIdx] : -1;
          if (pos < 0 || preservedEdgeOrigin[pos] !== 0) {
            activeEdgesA.push(eIn);
            activeEdgeIndicesA.push(k);
          }
        }
      }
      let activeFacesB: Brep['faces'][number][] | undefined;
      let activeFaceIndicesB: number[] | undefined;
      let activeEdgesB: Brep['edges'][number][] | undefined;
      let activeEdgeIndicesB: number[] | undefined;
      if (hasFrozenB && bB !== null && seenFaceB !== null) {
        const curB: Brep = bB;
        const maskB: Uint8Array = seenFaceB;
        activeFacesB = [];
        activeFaceIndicesB = [];
        for (let k = 0; k < curB.faces.length; k++) {
          if (!maskB[k]) {
            activeFacesB.push(curB.faces[k]);
            activeFaceIndicesB.push(k);
          }
        }
        activeEdgesB = [];
        activeEdgeIndicesB = [];
        const feArrB = frozenEdgeIdx.get(curB);
        const feB = feArrB ? undefined : frozenEdge.get(curB);
        for (let k = 0; k < curB.edges.length; k++) {
          const eIn: Brep['edges'][number] = curB.edges[k];
          const eIdx: number = feArrB ? feArrB[k] : (feB?.get(eIn.id) ?? -1);
          const pos = eIdx >= 0 ? usedEdgePos[eIdx] : -1;
          if (pos < 0 || preservedEdgeOrigin[pos] !== 1) {
            activeEdgesB.push(eIn);
            activeEdgeIndicesB.push(k);
          }
        }
      }
      let dirtyFaceSources: (readonly { readonly operand: 0 | 1; readonly faceId: string }[] | null)[] | undefined;
      if (trace) {
        dirtyFaceSources = new Array(dirtyFacePieces.length);
        for (let di = 0; di < dirtyFacePieces.length; di++) {
          const pi = dirtyFacePieces[di];
          const set = pi >= 0 && pi < pieces.length ? sourcesOfPiece(pieces[pi], trace) : trace.unknown;
          const srcs = set.complete ? set.sources : null;
          dirtyFaceSources[di] = srcs;
          const fi = dirtyFaceIndices[di];
          if (
            srcs &&
            srcs.length === 1 &&
            pi >= 0 &&
            pi < pieces.length &&
            pieces[pi].out === 1
          ) {
            const op = srcs[0].operand;
            const opBrep = op === 0 ? bA : bB;
            if (opBrep && checkOperandCertified(opBrep)) {
              subsetFaceOrigin[fi] = op;
            }
          }
        }
      }
      certifiedScope = {
        frozenFaceOrigin,
        subsetFaceOrigin,
        preservedEdgeOrigin,
        hasFrozenA,
        hasFrozenB,
        dirtyFaceIndices,
        dirtyEdgeIndices,
        distinctPointVerticesCertified: vertexMergeTol > Math.max(tol, inputTol) && !hasMultiDiscPoint,
        ...(dirtyFaceSources ? { dirtyFaceSources } : {}),
        ...(activeFacesA ? { activeFacesA, activeFaceIndicesA } : {}),
        ...(activeFacesB ? { activeFacesB, activeFaceIndicesB } : {}),
        ...(activeEdgesA ? { activeEdgesA, activeEdgeIndicesA } : {}),
        ...(activeEdgesB ? { activeEdgesB, activeEdgeIndicesB } : {}),
      };
    }
  }
  // Solids that touch at a vertex give a non-manifold result; refuse it plainly (unless `nonManifold: 'keep'`).
  const report = checkBrepWithFrozenScope(result, keepNonManifold ? { allowNonManifold: true } : undefined, certifiedScope);
  if (!report.valid) throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): ${report.issues[0]}`, report, undefined, nonManifoldContactDiagnostic('non-manifold-edge-pinch'));
  if (certifiedScope) setBooleanCertifiedFrozenScope(result, certifiedScope);
  if (!keepNonManifold && !sheetMode && !hasMultiDiscPoint && vertexMergeTol > 0) {
    setCertifiedVertexSeparation(result, vertexMergeTol);
  }
  if (collapsed && !keepNonManifold) {
    const strict = checkBrepStrict(result);
    if (!strict.valid) brepGeometry(`analytic Boolean: the inputs graze within ${+(vertexMergeTol).toPrecision(3)} mm (the merge radius) and the sliver between them cannot be built: ${strict.issues[0]}`, strict);
  }
  if (!sheetMode) propagateFrozenFaceCache(result, frozenAt, bodies, tol);
  if (trace) {
    const edgeSources = trace.edgeOwners ? new Map<string, BooleanEdgeSource>() : undefined;
    if (edgeSources) {
      const outputIds = new Set(result.edges.map(edge => edge.id));
      for (const edge of edges) {
        if (!outputIds.has(edge.id)) continue;
        let curve: Curve, t0: number, t1: number;
        if (edge.curve) { curve = edge.curve; [t0, t1] = curveDomain(curve); }
        else if (edge.k?.kind === 'param' && edge.k.src) { curve = edge.k.src; t0 = edge.k.t0; t1 = edge.k.t1; }
        else continue;
        const owners = trace.edgeOwners!.get(curve);
        if (owners) edgeSources.set(edge.id, { curve, t0, t1, owners });
      }
    }
    recordFaceSources(result, pieces, bodies, id, trace, edgeSources);
  }
  return result;
}
