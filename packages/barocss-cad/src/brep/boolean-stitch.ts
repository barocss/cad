// Analytic boolean stitching, cubic/NURBS curve fitting, surface chart unwrapping, and self-touch checks.
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { BrepError, type Brep, checkBrep, lineCurve, buildBrep } from './brep-core.js';
import { analyticDescriptorForPiece } from './analytic-descriptor.js';
import { rulingDirection, cylinderRulingBinding, planarRulingBinding } from './native-chart-boundary.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { type XY, type CurveRegion2, regionRings, segAt as segAtAny, regionArea, type CurveSegment2, segIntegral } from './curved-arrangement.js';
import { nameEdges } from './prismatic-solid.js';
import { curveEvaluator, curveDomain } from '../core/math.js';
import { type BooleanTolerances, geometryScaleMM } from '../numeric-policy.js';
import { add, scale, unit, sub, len, dot, cross } from '../core/vec3.js';
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import type { Curve, Surface } from '../types.js';
import { type P3, type Curve3, arcAt, paramAt, type Surf, wrap, nurbsParam, to3, type GFace, normalOut, TWO_PI } from './analytic-surface.js';
import { Refused, INNER_QUARTERS, midOf, curve3, onCurve, offSurface, pointOf, type Piece, type FrozenFace, type BooleanFaceSourceTrace, type NonManifoldMode, PointSet3, startOf, endOf, curve3Of, exactly, hypotWithin3, nearCurve, part, StitchIncidenceError, nonManifoldContactDiagnostic, buildFaceBvh, DegenerateRays, propagateFrozenFaceCache, type BooleanEdgeSource, recordFaceSources } from './boolean-geometry.js';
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
import { clusterSortAxis, collapseThinLensEdges, frozenFaceKeepsLoops, regionLength, splitTouchingEdges, twicePassed, unspike } from './boolean-stitch-cleanup.js';
export { touchChecked };


export function stitch(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  // (Frozen faces — far from the other operand, kept whole — keep their input loops; their edges are put in first, and a
  // neighbour's boundary along one finds it as a copy of a curve is found. If that does not close up, the whole is rebuilt.)
  if (frozen?.size) { try { return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, frozen, trace, nonManifold); } catch (e) { if (!(e instanceof BrepError)) throw e; } }
  return stitchWith(pieces, id, tols, exactEdges, inputTol, names, edgeFitTolerance, undefined, trace, nonManifold);
}
function stitchWith(pieces: Piece[], id: string, tols: BooleanTolerances, exactEdges = false, inputTol = 0, names?: readonly (string | undefined)[], edgeFitTolerance?: number, frozen?: ReadonlyMap<Piece, FrozenFace>, trace?: BooleanFaceSourceTrace, nonManifold: NonManifoldMode | 'sheet' = 'refuse'): Brep {
  const tol = tols.baseTol, { solveTol, edgeFitTol, curveSnapTol, vertexMergeTol, marchTol, broadPhasePadTol } = tols;
  const frozenAt = pieces.map(p => frozen?.get(p) ?? null);
  // Vertices merge a little more loosely than curves are fitted: an edge meeting a surface it touches
  // (a double root, as where a fillet meets a sloping side) lands within √ε of its true point.
  const set = new PointSet3(vertexMergeTol);
  // A closed curve (a full circle as one edge) starts and ends at one vertex: split it in halves.
  const open = (k: Curve3): Curve3[] => {
    if (len(sub(startOf(k), endOf(k))) > tol) return [k];
    if (k.kind === 'arc') return [{ ...k, sweep: k.sweep / 2 }, { ...k, u: unit(sub(arcAt(k, k.sweep / 2), k.c)), sweep: k.sweep / 2 }];
    if (k.kind === 'param') { const m = (k.t0 + k.t1) / 2; return [{ ...k, t1: m }, { ...k, t0: m }]; }
    return [k];
  };
  // Curves of no length (a domain side at a pole) are not edges.
  const point = (k: Curve3) => [0.25, 0.5, 0.75, 1].every(u => len(sub(pointOf(k, u), startOf(k))) <= tol);
  // (A piece of an input edge's own curve stays that curve: no fit, D90.)
  const fitTol = edgeFitTolerance ?? edgeFitTol;
  const ringsOf = (p: Piece) => regionRings(p.region).map(r => r.flatMap(g => { const k = curve3Of(p.face, g, solveTol); return point(k) ? [] : open(exactEdges && k.kind === 'param' && k.exact ? exactly(k, solveTol) : k).flatMap(x => x.kind === 'param' && x.src ? [x] : fitPieces(x, fitTol, 0, edgeFitTolerance !== undefined)); }));
  // (A frozen face's input records, its loops outer first.)
  const recordsOf = new Map<Brep, { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]>; loops: Map<string, Brep['loops'][number]>; coedges: Map<string, Brep['coedges'][number]> }>();
  const records = (b: Brep) => {
    let r = recordsOf.get(b);
    if (!r) {
      const eMap = new Map<string, Brep['edges'][number]>();
      for (let i = 0; i < b.edges.length; i++) { const e = b.edges[i]; eMap.set(e.id, e); }
      const vMap = new Map<string, Brep['vertices'][number]>();
      for (let i = 0; i < b.vertices.length; i++) { const v = b.vertices[i]; vMap.set(v.id, v); }
      const lMap = new Map<string, Brep['loops'][number]>();
      for (let i = 0; i < b.loops.length; i++) { const l = b.loops[i]; lMap.set(l.id, l); }
      const cMap = new Map<string, Brep['coedges'][number]>();
      for (let i = 0; i < b.coedges.length; i++) { const c = b.coedges[i]; cMap.set(c.id, c); }
      r = { edges: eMap, vertices: vMap, loops: lMap, coedges: cMap };
      recordsOf.set(b, r);
    }
    return r;
  };
  const loopsOf = new Map<FrozenFace, Brep['coedges'][number][][]>();
  const frozenLoops = (z: FrozenFace) => { let L = loopsOf.get(z); if (!L) { const R = records(z.brep), outer = z.face.loops.find(l => R.loops.get(l)!.kind === 'outer')!; L = [outer, ...z.face.loops.filter(l => l !== outer)].map(l => R.loops.get(l)!.coedges.map(c => R.coedges.get(c)!)); loopsOf.set(z, L); } return L; };
  // (A frozen face stays frozen only where its rebuilt boundary would be its input loops one for one — no curve left out,
  // halved or fitted in pieces — so the result's edges are the full rebuild's.)
  const rings = pieces.map((p, pi) => {
    const z = frozenAt[pi];
    if (!z) return ringsOf(p);
    const L = frozenLoops(z);
    if (edgeFitTolerance === undefined && frozenFaceKeepsLoops(p.face.surf, L, records(z.brep), tol, exactEdges)) return [];
    const rs = ringsOf(p);
    if (rs.length !== L.length || rs.some((r, i) => r.length !== L[i].length)) { frozenAt[pi] = null; return rs; }
    return [];
  });
  // (Frozen faces' vertices go in as their pieces come, at their input points. Non-frozen curve endpoint IDs are cached
  // in ringEnds so alias merging and loop building avoid redundant startOf/endOf + PointSet3.find calls.)
  const addedVertex = new Map<Brep, Map<string, number>>();
  const ringEnds: (Int32Array[] | null)[] = new Array(rings.length);
  for (let pi = 0; pi < rings.length; pi++) {
    const z = frozenAt[pi];
    if (z) {
      ringEnds[pi] = null;
      const R = records(z.brep); let seen = addedVertex.get(z.brep); if (!seen) { seen = new Map(); addedVertex.set(z.brep, seen); }
      for (const loop of frozenLoops(z)) for (const c of loop) for (const v of R.edges.get(c.edge)!.vertices) if (!seen.has(v)) seen.set(v, set.add(R.vertices.get(v)!.point as P3));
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
        if (a !== b && len(sub(P[a], P[b])) <= marchTol) alias[b] = a;
      }
    }
  }
  const vertexOf = (x: P3) => canon(set.find(x));
  // Split at every vertex lying on a curve (T-junctions between neighbouring pieces).
  const edges: { id: string; k?: Curve3; v: [number, number]; mid?: P3; by: number; curve?: Curve }[] = [], between = new Map<number, number[]>();
  const edgeCurveOf = (rec: { k?: Curve3; curve?: Curve }): Curve3 => rec.k ?? (rec.k = curve3(rec.curve!, true));
  const edgeMidOf = (rec: { k?: Curve3; mid?: P3; curve?: Curve }): P3 => rec.mid ?? (rec.mid = midOf(edgeCurveOf(rec)));
  let piece = -1, collapsed = 0;
  const EDGE_KEY_STRIDE = 67108864;
  const edgeOf = (k: Curve3, a: number, b: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
    let e = -1;
    let mid: P3 | undefined;
    if (list !== undefined) {
      const kLoose = k.kind === 'param' && !k.exact;
      for (let li = 0; li < list.length; li++) {
        const i = list[li], ek = edgeCurveOf(edges[i]);
        const eps = kLoose || (ek.kind === 'param' && !ek.exact) ? marchTol : curveSnapTol;
        if (mid === undefined) mid = midOf(k);
        const em = edgeMidOf(edges[i]);
        if (hypotWithin3(em[0] - mid[0], em[1] - mid[1], em[2] - mid[2], eps) || onCurve(ek, mid, eps) !== null) {
          e = i;
          break;
        }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push(mid !== undefined ? { id: `${id}_e${e}`, k, v: [a, b], mid, by: piece } : { id: `${id}_e${e}`, k, v: [a, b], by: piece });
      if (list) list.push(e); else between.set(key, [e]);
    } else if (edges[e].by === piece && (k.kind === 'param' || edgeCurveOf(edges[e]).kind === 'param')) collapsed++;
    return { edge: edges[e].id, sense: (edges[e].v[0] === a ? 'forward' : 'reversed') as 'forward' | 'reversed', index: e };
  };
  // (Frozen faces' edges first, each once: their input curves, between their vertices; k/mid materialized lazily on collision.)
  const frozenEdge = new Map<Brep, Map<string, number>>();
  pieces.forEach((_, pi) => {
    const z = frozenAt[pi]; if (!z) return;
    const R = records(z.brep), vIdx = addedVertex.get(z.brep)!; let seen = frozenEdge.get(z.brep); if (!seen) { seen = new Map(); frozenEdge.set(z.brep, seen); }
    for (const loop of frozenLoops(z)) for (const c of loop) {
      if (seen.has(c.edge)) continue;
      const e = R.edges.get(c.edge)!, a = vertexOf(R.vertices.get(e.vertices[0])!.point as P3), b = vertexOf(R.vertices.get(e.vertices[1])!.point as P3);
      if (a === b) throw new BrepError('TOPOLOGY', 'analytic Boolean: a frozen face has a closed edge');
      const i = edges.length, lo = a < b ? a : b, hi = a < b ? b : a, key = lo * EDGE_KEY_STRIDE + hi, list = between.get(key);
      edges.push({ id: `${id}_e${i}`, v: [a, b], by: -1, curve: e.curve });
      if (list) list.push(i); else between.set(key, [i]);
      seen.set(c.edge, i);
    }
  });
  // (Only the vertices in a curve's box can lie on it: a 3D point BVH over P, so flat/elongated bodies are O(log V).)
  const vertexBvh = buildVertexBvh(P), nearHits: number[] = [];
  const loops = rings.map((ps, pi) => {
    const z = frozenAt[pi];
    if (z) {
      const fMap = frozenEdge.get(z.brep)!;
      return frozenLoops(z).map(loop => loop.map(c => { const i = fMap.get(c.edge)!; return { edge: edges[i].id, sense: c.sense, index: i }; }));
    }
    piece = pi;
    const re = ringEnds[pi]!;
    return ps.map((ring, ri) => {
      const ev = re[ri];
      const out: ReturnType<typeof edgeOf>[] = [];
      for (let ki = 0; ki < ring.length; ki++) {
        const k = ring[ki], a = canon(ev[ki * 2]), b = canon(ev[ki * 2 + 1]);
        const hits = nearCurve(vertexBvh, k, tol, nearHits);
        let stops: { t: number; v: number }[] | null = null;
        for (let hi = 0; hi < hits.length; hi++) {
          const v = hits[hi];
          if (v === a || v === b || alias[v] !== v) continue;
          const t = onCurve(k, P[v], tol);
          if (t !== null) {
            if (stops === null) stops = [{ t: 0, v: a }];
            stops.push({ t, v });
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
      return out;
    });
  });
  loops.forEach((ls, pi) => {
    const f = pieces[pi].face;
    if (frozenAt[pi]) return;
    ls.forEach((ring, k) => unspike(ring, k > 0 ? 0 : 3, f.surf.kind !== 'plane' ? f : undefined, edges, marchTol));
    for (let k = ls.length - 1; k > 0; k--) if (!ls[k].length) ls.splice(k, 1);
  });
  const keepNonManifold = nonManifold === 'keep';
  const sheetMode = nonManifold === 'sheet';
  const droppedSpurPieces = new Set<number>();
  const collapsedLensEdges = new Set<number>();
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
      const openVertList = [...openVerts];
      for (let pi = 0; pi < loops.length; pi++) {
        if (frozenAt[pi]) continue;
        piece = pi;
        const ls = loops[pi];
        for (let li = 0; li < ls.length; li++) {
          const ring = ls[li];
          let changed = false;
          for (let ki = 0; ki < ring.length; ki++) {
            const idx = ring[ki].index;
            if (idx < preUse.length && preUse[idx] === 1) { changed = true; break; }
          }
          if (!changed) continue;
          const nextRing: ReturnType<typeof edgeOf>[] = [];
          for (let ki = 0; ki < ring.length; ki++) {
            const co = ring[ki], idx = co.index;
            if (idx >= preUse.length || preUse[idx] !== 1) { nextRing.push(co); continue; }
            const rec = edges[idx], a = rec.v[0], b = rec.v[1], k = edgeCurveOf(rec);
            let stops: { t: number; v: number }[] | null = null;
            for (let vi = 0; vi < openVertList.length; vi++) {
              const v = openVertList[vi];
              if (v === a || v === b) continue;
              const t = onCurve(k, P[v], curveSnapTol);
              if (t !== null) {
                if (stops === null) stops = [{ t: 0, v: a }];
                stops.push({ t, v });
              }
            }
            if (stops === null) { nextRing.push(co); continue; }
            stops.sort((x, y) => x.t - y.t);
            stops.push({ t: 1, v: b });
            const subs: ReturnType<typeof edgeOf>[] = [];
            for (let si = 0; si + 1 < stops.length; si++) {
              if (stops[si].v !== stops[si + 1].v) {
                subs.push(edgeOf(part(k, stops[si].t, stops[si + 1].t, P[stops[si].v], P[stops[si + 1].v]), stops[si].v, stops[si + 1].v));
              }
            }
            if (co.sense === 'forward') {
              for (let si = 0; si < subs.length; si++) nextRing.push(subs[si]);
            } else {
              for (let si = subs.length - 1; si >= 0; si--) {
                nextRing.push({ edge: subs[si].edge, sense: subs[si].sense === 'forward' ? 'reversed' : 'forward', index: subs[si].index });
              }
            }
          }
          ls[li] = nextRing;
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
          const uv = edges[u.index].v, nv = edges[n.index].v;
          const pu = u.sense === 'forward' ? uv[1] : uv[0];
          const pn = n.sense === 'forward' ? nv[0] : nv[1];
          const ra = vfind(slotOf(pu, u.index)), rb = vfind(slotOf(pn, n.index));
          if (ra !== rb) vparent[ra] = rb;
        }
      }
    }
  }
  const vertexIds = new Array<string | undefined>(keepNonManifold ? P.length : vSlots), vertexList: { id: string; point: P3 }[] = [];
  const vertexAt = (p: number, e: number) => {
    const r = keepNonManifold ? p : vfind(slotOf(p, e));
    let v = vertexIds[r];
    if (v === undefined) { v = `${id}_v${vertexList.length}`; vertexIds[r] = v; vertexList.push({ id: v, point: P[p] }); }
    return v;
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
        const u = ring[k], idx = u.index, cnt = useCount[idx], sgn = u.sense === 'forward' ? 1 : -1;
        if (cnt === 0) { usePiece0[idx] = pi; useSense0[idx] = sgn; }
        else if (cnt === 1) { usePiece1[idx] = pi; useSense1[idx] = sgn; }
        useCount[idx] = cnt + 1;
        if (sgn > 0) fwdCount[idx]++; else revCount[idx]++;
      }
    }
  }
  if (!keepNonManifold && !sheetMode) collapsed += collapseThinLensEdges(edges, loops, useCount, usePiece0, usePiece1, useSense0, useSense1, fwdCount, revCount, e => edgeCurveOf(edges[e]), 2 * Math.max(curveSnapTol, inputTol));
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
      const mid: [number, number, number] = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
      const p0Str = p0.map(x => +x.toFixed(4));
      const p1Str = p1.map(x => +x.toFixed(4));
      if (cnt === 1) {
        throw new StitchIncidenceError(
          `analytic Boolean: the result is not a manifold solid (open edge ${e} from ${p0Str} to ${p1Str} has 1 use)`,
          {
            diagnosticCode: 'STITCH_OPEN_EDGE',
            measured: 1,
            limit: 2,
            unit: 'count',
            location: mid,
            context: { edgeIndex: e, useCount: 1 },
          },
        );
      }
      if (cnt === 2) {
        throw new StitchIncidenceError(
          `analytic Boolean: the result is not a manifold solid (same-sense edge ${e} from ${p0Str} to ${p1Str} has 2 uses with identical orientation)`,
          {
            diagnosticCode: 'STITCH_SAME_SENSE_EDGE',
            measured: 2,
            limit: 2,
            unit: 'count',
            location: mid,
            context: { edgeIndex: e, useCount: 2, sense: useSense0[e] },
          },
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
    const p = pieces[pi], s = p.face.surf, region = p.region;
    if (s.kind === 'plane') return dot(s.n, s.o) * regionArea(region) / 3;
    if (s.kind === 'nurbs') {
      // Tetrahedra from the origin over the piece triangulated in its domain (the shell's sign and size).
      const sample = (r: readonly CurveSegment2[]) => r.flatMap(g => Array.from({ length: 16 }, (_, k) => segAtAny(g, k / 16)));
      let outer = sample(region.outer), holes = region.holes.map(sample);
      let area = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; area += a[0] * b[1] - b[0] * a[1]; }
      const flip = area < 0; if (flip) { outer = outer.slice().reverse(); holes = holes.map(h => h.slice().reverse()); }
      const pts = outer.concat(holes.flat()).map(q => to3(p.face, q)); let v = 0;
      for (const [a, b, c] of triangulatePinched(outer, holes, tol)) v += dot(pts[a], cross(pts[b], pts[c])) / 6;
      return flip ? -v : v;
    }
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
    return s.s * acc / 3;
  };
  const shells = new Map<number, number[]>(); pieces.forEach((_, i) => { if (droppedSpurPieces.has(i)) return; const r = find(i), list = shells.get(r); if (list) list.push(i); else shells.set(r, [i]); });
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
  const reach = P.reduce((r, x) => Math.max(r, len(x)), 1);
  interface ShellGroup { readonly members: number[]; volume: number; unsure: boolean; readonly getVolume?: () => number }
  const groups: ShellGroup[] = sheetMode ? [] : [...shells.values()].map(m => {
    if (!m.some(i => pieces[i].face.surf.kind === 'nurbs')) {
      const v = m.reduce((acc, i) => acc + volume(i), 0);
      return { members: m, volume: v, unsure: Math.abs(v) <= tol * reach * m.reduce((acc, i) => acc + regionLength(pieces[i].region), 0) };
    }
    const { faces, bvh } = shellIndex(m), voters = m.filter((_, k) => k % Math.max(1, Math.floor(m.length / 7)) === 0).slice(0, 7);
    const votes = voters.reduce((acc, i) => { const p = pieces[i], x = p.key, n = normalOut(Object.assign({}, p.face, { out: p.out }), x); return acc + (classify(add(x, scale(n, broadPhasePadTol)), null, faces, tols, bvh) === 'in' ? 1 : -1); }, 0);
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
  const edgeCurves = edges.map(e => e.curve ? Object.assign({}, e.curve, { id: e.id }) : nurbs(e.k!, e.id, P[e.v[0]], P[e.v[1]], fitTol, edgeFitTolerance !== undefined, vertexMergeTol));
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
  const faceNames: string[] = [], byName = new Map<string, number[]>();
  pieces.forEach((p, i) => { const n = p.face.name ?? `${id}.face`, list = byName.get(n); if (list) list.push(i); else byName.set(n, [i]); });
  for (const [n, list] of byName) {
    if (list.length === 1) { faceNames[list[0]] = n; continue; }
    clusterSortAxis(list, centerAt, 0, marchTol, fallbackByKey).forEach((i, k) => { faceNames[i] = `${n}#${k + 1}`; });
  }
  if (names) names.forEach((n, i) => { if (n !== undefined) faceNames[i] = n; });
  const baseEdgeTol = Math.max(tol, inputTol);
  const lensTolCap = Math.max(marchTol, 2 * Math.max(curveSnapTol, inputTol));
  const edgeList = edges.map((e, i) => {
    let edgeName = '';
    let edgeTolerance: number | undefined;
    if (useCount[i] === 2) {
      const n0 = faceNames[usePiece0[i]], n1 = faceNames[usePiece1[i]];
      edgeName = n0 === n1 ? n0 : n0 < n1 ? `${n0}|${n1}` : `${n1}|${n0}`;
      if (collapsedLensEdges.has(i)) {
        // Record true tolerant-edge gap (bounded by lensTolCap) when a degenerate lens collapsed onto this edge (#5290).
        const ev = curveEvaluator(edgeCurves[i]);
        const [t0, t1] = curveDomain(edgeCurves[i]);
        const f0 = pieces[usePiece0[i]].face, f1 = pieces[usePiece1[i]].face;
        let maxGap = 0;
        for (let s = 0; s <= 8; s++) {
          const pt = ev(t0 + (t1 - t0) * (s / 8));
          const g0 = offSurface(f0, pt, lensTolCap), g1 = offSurface(f1, pt, lensTolCap);
          if (g0 > maxGap) maxGap = g0;
          if (g1 > maxGap) maxGap = g1;
        }
        if (maxGap > 10 * baseEdgeTol && maxGap <= lensTolCap) edgeTolerance = Math.max(baseEdgeTol, Math.min(lensTolCap, maxGap / 8));
      }
    } else if (useCount[i] === 1) {
      edgeName = faceNames[usePiece0[i]];
    }
    return {
      id: e.id,
      curve: edgeCurves[i],
      vertices: [vertexAt(e.v[0], i), vertexAt(e.v[1], i)] as [string, string],
      name: edgeName,
      ...(edgeTolerance !== undefined ? { tolerance: edgeTolerance } : {}),
    };
  });
  nameEdges(edgeList);
  const vertexPoints = new Map<string, P3>();
  for (let vi = 0; vi < vertexList.length; vi++) vertexPoints.set(vertexList[vi].id, vertexList[vi].point);
  let hadPinchedFace = false;
  loops.forEach((ls, pi) => {
    if (!frozenAt[pi] && pieces[pi].face.surf.kind === 'plane') {
      const at = twicePassed(ls, edgeList, vertexPoints, vertexMergeTol);
      if (at) {
        if (keepNonManifold) { hadPinchedFace = true; }
        else throw new BrepError('GEOMETRY', `analytic Boolean: the result touches itself at (${at.map(x => +x.toFixed(4))}): a face's boundary passes that point twice; the inputs touch along a line there`);
      }
    }
  });
  const surface = (pi: number): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const p = pieces[pi], s = p.face.surf, z = frozenAt[pi];
    if (z) return { surface: { ...(z.face.surface as Surface), id: `${id}_s${pi}` }, sense: z.face.sense };
    if (s.kind === 'nurbs') return { surface: s.S, sense: s.sense * p.out > 0 ? 'forward' : 'reversed' };
    // (A plane or cylinder piece is spanned over its edges' control points in its own coordinates.)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    const faceLoops = loops[pi];
    if (s.kind === 'plane') {
      const ox = s.o[0], oy = s.o[1], oz = s.o[2];
      const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
      const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
      for (let li = 0; li < faceLoops.length; li++) {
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
      return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        controlPoints: [[at(u0 - pad, v0 - pad), at(u0 - pad, v1 + pad)], [at(u1 + pad, v0 - pad), at(u1 + pad, v1 + pad)]], weights: [[1, 1], [1, 1]] }, sense: p.out > 0 ? 'forward' : 'reversed' };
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
    let th0 = Math.min(u0, u1) / (s.s * s.r), th1 = Math.max(u0, u1) / (s.s * s.r);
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
          const nSamp = ev ? Math.max(8, Math.min(32, cps.length)) : Math.max(1, cps.length - 1);
          let edgeLo = Infinity, edgeHi = -Infinity;
          for (let k = 0; k <= nSamp; k++) {
            const frac = use.sense === 'forward' ? k / nSamp : 1 - k / nSamp;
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
    const base: Curve3 = { kind: 'arc', c: add(s.c, scale(s.a, v0)), n: s.a, r: s.r, u: unit(add(scale(s.e1, Math.cos(lo)), scale(s.e2, Math.sin(lo)))), sweep: Math.max(hi - lo, 1e-9) };
    const curve = nurbs(base, `${id}_b${pi}`, arcAt(base, 0), arcAt(base, base.sweep));
    return { surface: { kind: 'surface', id: `${id}_s${pi}`, degreeU: curve.degree, degreeV: 1, knotsU: [...curve.knots], knotsV: [0, 0, 1, 1],
      controlPoints: curve.controlPoints.map(q => [q, add(q, scale(s.a, v1 - v0))]), weights: curve.weights.map(w => [w, w]) }, sense: s.s * p.out > 0 ? 'forward' : 'reversed' };
  };
  const faceInput = (pi: number) => {
    const chart = surface(pi), inherited = pieces[pi].face.nativeRulings, z = frozenAt[pi];
    const analytic = z ? z.face.analytic : analyticDescriptorForPiece(pieces[pi].face.surf, pieces[pi].out, pieces[pi].face.analytic, chart.surface);
    const roundoff = inherited ? 512 * Number.EPSILON * Math.max(1, geometryScaleMM(chart.surface.controlPoints.flat())) : 0;
    return { id: 'f' + pi, name: faceNames[pi], ...chart, ...(analytic ? { analytic } : {}), loops: loops[pi].map((uses2, li) => ({
      kind: li === 0 ? 'outer' as const : 'inner' as const,
      uses: uses2.map(u => {
        const edge = edgeList[u.index].curve;
        const pcurve = inherited?.some(source => rulingDirection(edge, source.controlPoints, roundoff) !== undefined)
          ? cylinderRulingBinding(edge, chart.surface, roundoff) ?? planarRulingBinding(edge, chart.surface, roundoff) : undefined;
        return pcurve ? { edge: u.edge, sense: u.sense, pcurve } : { edge: u.edge, sense: u.sense };
      }),
    })) };
  };
  if (droppedSpurPieces.size > 0) {
    for (const pi of droppedSpurPieces) {
      for (const ring of loops[pi]) {
        for (const u of ring) useCount[u.index] = Math.max(0, useCount[u.index] - 1);
      }
    }
  }
  const usedEdges: (typeof edgeList)[number][] = [];
  const usedVertices = new Set<string>();
  for (let i = 0; i < edgeList.length; i++) {
    if (useCount[i] === 0) continue;
    const e = edgeList[i];
    usedEdges.push(e);
    usedVertices.add(e.vertices[0]);
    usedVertices.add(e.vertices[1]);
  }
  let builtBodies: { id: string; kind: 'solid' | 'general' | 'sheet'; shells: { id: string; closed: boolean; faces: ReturnType<typeof faceInput>[] }[] }[];
  if (sheetMode) {
    builtBodies = [{
      id: `${id}_body0`,
      kind: 'sheet',
      shells: [...shells.values()].map((members, si) => ({ id: 's' + si, closed: false, faces: members.map(faceInput) })),
    }];
  } else if (!keepNonManifold) {
    builtBodies = bodies.map((bd, k) => ({
      id: `${id}_body${k}`,
      kind: 'solid' as const,
      shells: [bd.outer].concat(bd.cavities).map((g, si) => ({ id: 's' + si, closed: true, faces: g.members.map(faceInput) })),
    }));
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
      const list = grouped.get(r);
      if (list) list.push(bi); else grouped.set(r, [bi]);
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
    vertices: vertexList.filter(v => usedVertices.has(v.id)),
    edges: usedEdges,
    bodies: builtBodies,
    tolerance: Math.max(tol, inputTol) });
  // Solids that touch at a vertex give a non-manifold result; refuse it plainly (unless `nonManifold: 'keep'`).
  const report = checkBrep(result, keepNonManifold ? { allowNonManifold: true } : undefined);
  if (!report.valid) throw new BrepError('TOPOLOGY', `analytic Boolean: the result is not a manifold solid (the inputs touch along an edge or at a vertex): ${report.issues[0]}`, report, undefined, nonManifoldContactDiagnostic('non-manifold-edge-pinch'));
  if (collapsed && !keepNonManifold) {
    const strict = checkBrep(result, { strict: true });
    if (!strict.valid) throw new BrepError('GEOMETRY', `analytic Boolean: the inputs graze within ${+(vertexMergeTol).toPrecision(3)} mm (the merge radius) and the sliver between them cannot be built: ${strict.issues[0]}`, strict);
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
