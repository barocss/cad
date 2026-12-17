// The strict geometric checks of checkBrep (L0 validation, RB2), beyond topology: every edge lies on the
// surfaces of the faces using it, no loop crosses itself or another loop of its face (in the face's
// parameters), no face is a sliver (narrower than its tolerance allows), and no tolerance has grown past a cap
// of the model's size. Kept out of the builders' own checks (assertValidBrep): they cost point inversions.
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import type { Brep, BrepCoedge, BrepFace, BrepVertex } from './brep-core.js';
import type { Curve, FacetPatch, Point, Surface, XY } from '../types.js';
import { add, cross, dist, dot, scale, sub, unit } from '../core/vec3.js';
import { rationalEdgeStations } from './compressed-edge-stations.js';
import {
  beginStrictLensKey,
  endStrictLensKey,
  feedStrictLensNeighbor,
  getCachedStrictFace,
  hasCachedStrictLens,
  setCachedStrictFace,
  setCachedStrictLens,
  strictFaceKey,
} from './brep-check-cache.js';

/** Every polyline edge vertex of a facet face is one of its patch's vertices (exactly). */
function facetEdgesOnPatch(face: BrepFace, P: Float64Array, maps: Maps, add: (kind: string, detail: string) => void): void {
  const have = new Set<string>();
  for (let i = 0; i < P.length; i += 3) have.add(`${P[i]},${P[i + 1]},${P[i + 2]}`);
  for (const lid of face.loops) for (const cid of maps.loops.get(lid)?.coedges ?? []) {
    const e = maps.edges.get(maps.coedges.get(cid)?.edge ?? ''); if (!e) continue;
    for (const p of e.curve.controlPoints) if (!have.has(`${p[0]},${p[1]},${p[2]}`)) { add('geometry', `edge ${e.id} leaves the facets of face ${face.id}`); return; }
  }
}

export interface StrictGeometry { maximumEdgeSurfaceGapMM: number }
interface Maps { loops: Map<string, Brep['loops'][number]>; coedges: Map<string, Brep['coedges'][number]>; edges: Map<string, Brep['edges'][number]> }
interface StrictCacheContext {
  readonly vertices: ReadonlyMap<string, BrepVertex>;
  readonly issueCount: () => number;
  readonly getSurfaceHash: (s: Surface | FacetPatch) => string;
  readonly getCurveHash: (c: Curve) => string;
}

function appendCoedgeByEdge(map: Map<string, BrepCoedge[]>, edgeId: string, coedge: BrepCoedge): void {
  const existing = map.get(edgeId);
  if (existing) existing.push(coedge);
  else map.set(edgeId, [coedge]);
}

function otherAdjacentFace(
  edgeId: string,
  face: BrepFace,
  faceByLoop: ReadonlyMap<string, BrepFace>,
  coedgesByEdge: ReadonlyMap<string, readonly BrepCoedge[]>,
): BrepFace | undefined {
  const list = coedgesByEdge.get(edgeId);
  if (!list) return undefined;
  for (let i = 0; i < list.length; i++) {
    const other = faceByLoop.get(list[i].loop);
    if (other && other !== face) return other;
  }
  return undefined;
}

/** Samples along an edge use (a line: its ends and middle; a curve: 9), in the coedge's direction. */
const SAMPLES_LINE = 3, SAMPLES_CURVE = 9;
/** A tolerance may grow to this share of the model's size (at least 1 mm across): past it, it has blown up (a sewing or fitting default is 1e-3 at most). */
export const TOLERANCE_CAP = 1e-3;

/** A face's way of mapping a point to its parameters and measuring how far off its surface the point is. */
interface Mapper { uv(p: Point, hint: XY | null): XY; gap(p: Point, q: XY): number; closed: boolean; planar: boolean; ku: number; kv: number }

/** A flat bilinear patch: parameters by projection, the gap as the distance from its plane. */
function planeMapper(face: BrepFace): Mapper | null {
  const S = face.surface as Surface;
  if (S.degreeU !== 1 || S.degreeV !== 1 || S.controlPoints.length !== 2 || S.controlPoints[0].length !== 2) return null;
  const [[p00, p01], [p10]] = S.controlPoints, u = sub(p10, p00), v = sub(p01, p00), n = cross(u, v), l = Math.hypot(n[0], n[1], n[2]);
  if (!(l > 0) || Math.hypot(...sub(S.controlPoints[1][1], add(p10, v))) > 1e-9 * Math.max(1, Math.hypot(...u), Math.hypot(...v))) return null;
  const nn: Point = [n[0] / l, n[1] / l, n[2] / l], e1 = unit(u), e2 = cross(nn, e1);
  return { uv: p => { const d = sub(p, p00); return [dot(d, e1), dot(d, e2)]; }, gap: p => Math.abs(dot(sub(p, p00), nn)), closed: false, planar: true, ku: 1, kv: 1 };
}

/** Any other patch: Newton from the nearest of a 16 × 16 grid; closed when its sides meet (a seam) or collapse (a pole). */
function surfaceMapper(face: BrepFace): Mapper {
  const S = face.surface as Surface, at = surfaceEvaluator(S), { u: U, v: V } = surfaceDomain(S), N = 16, grid: { a: number; b: number; p: Point }[] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const a = U[0] + (U[1] - U[0]) * i / N, b = V[0] + (V[1] - V[0]) * j / N; grid.push({ a, b, p: at(a, b) }); }
  let size = 1; for (const g of grid) size = Math.max(size, Math.abs(g.p[0]), Math.abs(g.p[1]), Math.abs(g.p[2]));
  let seamU = 0, seamV = 0;
  for (let k = 0; k <= N; k++) { seamU = Math.max(seamU, dist(grid[k].p, grid[N * (N + 1) + k].p)); seamV = Math.max(seamV, dist(grid[k * (N + 1)].p, grid[k * (N + 1) + N].p)); }
  // (Sides that meet or collapse make the parameter map of a boundary ambiguous: such faces skip the crossing test.)
  let collapsed = false;
  for (let k = 0; k < N && !collapsed; k++) collapsed = dist(grid[k].p, grid[k + 1].p) < 1e-9 * size || dist(grid[N * (N + 1) + k].p, grid[N * (N + 1) + k + 1].p) < 1e-9 * size
    || dist(grid[k * (N + 1)].p, grid[(k + 1) * (N + 1)].p) < 1e-9 * size || dist(grid[k * (N + 1) + N].p, grid[(k + 1) * (N + 1) + N].p) < 1e-9 * size;
  const closed = seamU < 1e-7 * size || seamV < 1e-7 * size || collapsed;
  // (Seeds off collapsed sides: at a pole one parameter is arbitrary and Newton cannot move along it.)
  const row = (i: number) => grid.slice(i * (N + 1), i * (N + 1) + N + 1), column = (j: number) => grid.filter((_, k) => k % (N + 1) === j);
  const pole = (line: { p: Point }[]) => line.every(g => dist(g.p, line[0].p) < 1e-9 * size);
  const polar = new Set([row(0), row(N), column(0), column(N)].filter(pole).flat());
  const seeds = grid.filter(g => !polar.has(g));
  return { uv: (p, hint) => nearestUV(at, U, V, seeds.length ? seeds : grid, p, hint), gap: (p, q) => dist(at(q[0], q[1]), p), closed, planar: false, ku: 1 / Math.max(1e-300, U[1] - U[0]), kv: 1 / Math.max(1e-300, V[1] - V[0]) };
}
/**
 * The parameters of the surface point nearest p: damped Newton (Levenberg–Marquardt, finite differences) from
 * the four nearest grid points and from `hint` (the previous sample's parameters along an edge), keeping the
 * best; a step is taken only when it brings the point nearer, so a pole (where the derivatives vanish) cannot
 * throw it off.
 */
function nearestUV(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], grid: readonly { a: number; b: number; p: Point }[], p: Point, hint: XY | null): XY {
  const near: number[] = [], nd: number[] = [];
  for (let i = 0; i < grid.length; i++) {
    const d = dist2(grid[i].p, p);
    if (near.length === 4 && d >= nd[3]) continue;
    let k = near.length < 4 ? near.length : 3;
    while (k > 0 && nd[k - 1] > d) k--;
    near.splice(k, 0, i); nd.splice(k, 0, d); if (near.length > 4) { near.pop(); nd.pop(); }
  }
  let best: XY = [grid[near[0]].a, grid[near[0]].b], bd = Math.sqrt(nd[0]);
  const starts: XY[] = near.map(i => [grid[i].a, grid[i].b] as XY); if (hint) starts.unshift(hint);
  for (const s of starts) { const q = descend(at, U, V, s[0], s[1], p), d = dist(at(q[0], q[1]), p); if (d < bd) { bd = d; best = q; } if (bd === 0) break; }
  return best;
}
/** Levenberg–Marquardt on |S(a, b) − p|² from (a, b), within the domain. */
function descend(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], a: number, b: number, p: Point): XY {
  let q = at(a, b), f = dist2(q, p), lambda = 1e-6;
  for (let it = 0; it < 60 && f > 0; it++) {
    const ha = 1e-7 * (U[1] - U[0]), hb = 1e-7 * (V[1] - V[0]), ia = a + ha <= U[1] ? ha : -ha, ib = b + hb <= V[1] ? hb : -hb;
    const qa = at(a + ia, b), qb = at(a, b + ib);
    const Su: Point = [(qa[0] - q[0]) / ia, (qa[1] - q[1]) / ia, (qa[2] - q[2]) / ia], Sv: Point = [(qb[0] - q[0]) / ib, (qb[1] - q[1]) / ib, (qb[2] - q[2]) / ib], r = sub(p, q);
    const g11 = dot(Su, Su), g12 = dot(Su, Sv), g22 = dot(Sv, Sv), r1 = dot(r, Su), r2 = dot(r, Sv), scale = g11 + g22 || 1;
    let moved = false;
    for (let tries = 0; tries < 12 && !moved; tries++) {
      const d11 = g11 + lambda * scale, d22 = g22 + lambda * scale, det = d11 * d22 - g12 * g12;
      if (!(Math.abs(det) > 1e-300)) { lambda *= 10; continue; }
      const na = Math.min(U[1], Math.max(U[0], a + (r1 * d22 - r2 * g12) / det)), nb = Math.min(V[1], Math.max(V[0], b + (d11 * r2 - g12 * r1) / det));
      const nq = at(na, nb), nf = dist2(nq, p);
      if (nf < f) {
        const step = Math.max(Math.abs(na - a) / (U[1] - U[0]), Math.abs(nb - b) / (V[1] - V[0]));
        a = na; b = nb; q = nq; f = nf; lambda = Math.max(1e-12, lambda / 10);
        if (step < 1e-15) return [a, b];
        moved = true;
      } else lambda *= 10;
    }
    if (!moved) break;
  }
  return [a, b];
}

/**
 * The strict checks over all faces, reporting problems through `add` (kind, detail); returns the largest
 * distance of an edge sample from a surface using it. `size`: the model's extent (tolerances scale with it).
 */
function planarWidth(rings: readonly XY[][], perimeter: number): number {
  let area = 0; rings.forEach((r, k) => { const a = Math.abs(polygonArea(r)); area += k === 0 ? a : -a; });
  return perimeter > 0 ? 2 * area / perimeter : 0;
}
/** Scale admission shares strict's planar-width test without curved Newton/lens checks. */
export function planarScaleSliver(brep: Brep): string | undefined {
  const loops = new Map(brep.loops.map(x => [x.id, x])), coedges = new Map(brep.coedges.map(x => [x.id, x])), edges = new Map(brep.edges.map(x => [x.id, x]));
  for (const face of brep.faces) {
    if (face.surface.kind === 'facets') continue;
    const mapper = planeMapper(face); if (!mapper) continue;
    const rings: XY[][] = []; let perimeter = 0, tolerance = 0;
    for (const lid of face.loops) {
      const ring: XY[] = [];
      for (const cid of loops.get(lid)?.coedges ?? []) {
        const c = coedges.get(cid), edge = c && edges.get(c.edge); if (!c || !edge) continue;
        tolerance = Math.max(tolerance, edge.tolerance);
        const at = curveEvaluator(edge.curve), [a, b] = curveDomain(edge.curve);
        const count = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 ? SAMPLES_LINE : SAMPLES_CURVE;
        const stations = rationalEdgeStations(edge.curve, count);
        const samples = stations?.length ?? count;
        let last: Point | undefined;
        for (let k = 0; k < samples; k++) {
          const f = k / (count - 1);
          const t = c.sense === 'forward' ? stations?.[k] ?? a + (b - a) * f : stations?.[samples - 1 - k] ?? b - (b - a) * f;
          const p = at(t);
          if (last) perimeter += dist(last, p);
          if (k < samples - 1) ring.push(mapper.uv(p, null));
          last = p;
        }
      }
      rings.push(ring);
    }
    const width = planarWidth(rings, perimeter);
    if (perimeter > 0 && width < tolerance) return `face ${face.id} is a sliver (width ${width.toExponential(2)} mm)`;
  }
  return undefined;
}

export function strictGeometry(brep: Brep, maps: Maps, size: number, add: (kind: string, detail: string) => void, ctx?: StrictCacheContext): StrictGeometry {
  let maximumEdgeSurfaceGapMM = 0;
  const sizeScale = Math.max(1, size);
  const cap = TOLERANCE_CAP * sizeScale;
  for (const e of brep.edges) if (e.tolerance > cap) add('tolerance', `edge ${e.id} tolerance ${e.tolerance} mm is past the cap ${cap} mm`);
  for (const v of brep.vertices) if (v.tolerance > cap) add('tolerance', `vertex ${v.id} tolerance ${v.tolerance} mm is past the cap ${cap} mm`);
  const faceByLoop = new Map<string, BrepFace>();
  for (let fi = 0; fi < brep.faces.length; fi++) {
    const f = brep.faces[fi];
    for (let li = 0; li < f.loops.length; li++) faceByLoop.set(f.loops[li], f);
  }
  const coedgesByEdge = new Map<string, BrepCoedge[]>();
  for (let ci = 0; ci < brep.coedges.length; ci++) {
    const c = brep.coedges[ci];
    appendCoedgeByEdge(coedgesByEdge, c.edge, c);
  }
  for (const face of brep.faces) {
    // (A lens: one loop of two edges between the same two vertices, the curves within a hundredth of their chord of
    // each other all along, and across one of them a face tangent to it — a seam between patches of one smooth surface
    // a hair beside the face that cut it, D102. Not a thin face of real geometry: a cylinder grazing a box makes lenses
    // as thin, their faces meeting at an angle.)
    let lens: { gap: number; chord: number } | null = null;
    let lensCacheKey: string | undefined;
    if (ctx && face.loops.length === 1) {
      const lp = maps.loops.get(face.loops[0]);
      if (lp && lp.coedges.length === 2) {
        const ce1 = maps.coedges.get(lp.coedges[0]), ce2 = maps.coedges.get(lp.coedges[1]);
        const ed1 = ce1 ? maps.edges.get(ce1.edge) : undefined, ed2 = ce2 ? maps.edges.get(ce2.edge) : undefined;
        if (ed1 && ed2 && ed1 !== ed2) {
          const o1 = otherAdjacentFace(ed1.id, face, faceByLoop, coedgesByEdge);
          const o2 = otherAdjacentFace(ed2.id, face, faceByLoop, coedgesByEdge);
          beginStrictLensKey(ctx.getSurfaceHash(face.surface), face.sense, ctx.getCurveHash(ed1.curve), ctx.getCurveHash(ed2.curve));
          feedStrictLensNeighbor(o1 ? ctx.getSurfaceHash(o1.surface) : null);
          feedStrictLensNeighbor(o2 ? ctx.getSurfaceHash(o2.surface) : null);
          lensCacheKey = endStrictLensKey();
          if (!hasCachedStrictLens(lensCacheKey)) {
            lens = lensGap(brep, face, maps, faceByLoop, coedgesByEdge);
            if (!lens) setCachedStrictLens(lensCacheKey);
          }
        }
      }
    } else {
      lens = lensGap(brep, face, maps, faceByLoop, coedgesByEdge);
    }
    if (lens) add('geometry', `face ${face.id} is a sliver: its two edges lie within ${lens.gap.toExponential(2)} mm of each other over a ${lens.chord.toExponential(2)} mm chord`);
    const fKey = ctx ? strictFaceKey(face, ctx.getSurfaceHash(face.surface), maps.loops, maps.coedges, maps.edges, ctx.vertices, ctx.getCurveHash) : undefined;
    if (fKey !== undefined) {
      const cachedFace = getCachedStrictFace(fKey);
      if (cachedFace !== undefined) {
        if (face.surface.kind === 'facets') {
          continue;
        }
        let minEdgeLimit = Infinity, maxFaceTol = 0;
        for (const lid of face.loops) {
          const lp = maps.loops.get(lid);
          if (!lp) continue;
          for (const cid of lp.coedges) {
            const c = maps.coedges.get(cid);
            const e = c ? maps.edges.get(c.edge) : undefined;
            if (!c || !e) continue;
            const lim = Math.max(10 * e.tolerance, 1e-6 * sizeScale);
            if (lim < minEdgeLimit) minEdgeLimit = lim;
            if (e.tolerance > maxFaceTol) maxFaceTol = e.tolerance;
          }
        }
        if (cachedFace.faceMaxGap <= minEdgeLimit && cachedFace.planarWidth >= maxFaceTol) {
          if (cachedFace.faceMaxGap > maximumEdgeSurfaceGapMM) maximumEdgeSurfaceGapMM = cachedFace.faceMaxGap;
          continue;
        }
      }
    }
    const issuesBefore = ctx ? ctx.issueCount() : 0;
    // (A facet face's edges are polylines through its own vertices: on it by construction. Checked here: each
    // polyline vertex is one of the patch's.)
    if (face.surface.kind === 'facets') {
      facetEdgesOnPatch(face, face.surface.positions, maps, add);
      if (ctx && fKey !== undefined && ctx.issueCount() === issuesBefore && issuesBefore < 32) setCachedStrictFace(fKey, 0, Infinity);
      continue;
    }
    const mapper = planeMapper(face) ?? surfaceMapper(face), rings: XY[][] = [], marks: (string | null)[][] = [];
    let perimeter = 0, faceTol = 0, faceMaxGap = 0, facePlanarWidth = Infinity;
    for (const lid of face.loops) {
      const loop = maps.loops.get(lid); if (!loop) continue;
      const ring: XY[] = [], mark: (string | null)[] = [];
      for (const cid of loop.coedges) {
        const c = maps.coedges.get(cid), e = c && maps.edges.get(c.edge); if (!c || !e) continue;
        faceTol = Math.max(faceTol, e.tolerance);
        const start = c.sense === 'forward' ? e.vertices[0] : e.vertices[1];
        const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve), line = e.curve.degree === 1 && e.curve.controlPoints.length === 2, n = line ? SAMPLES_LINE : SAMPLES_CURVE;
        const stations = mapper.planar ? rationalEdgeStations(e.curve, n) : undefined;
        const samples = stations?.length ?? n;
        // Edges stay within their own tolerance of the surface, or 1e-6 of the model where that is larger
        // (traced intersections are fitted to that).
        const limit = Math.max(10 * e.tolerance, 1e-6 * sizeScale);
        let last: Point | null = null, hint: XY | null = null;
        for (let k = 0; k < samples; k++) {
          const f = k / (n - 1);
          const t = c.sense === 'forward'
            ? stations?.[k] ?? (k === n - 1 ? t1 : t0 + (t1 - t0) * f)
            : stations?.[samples - 1 - k] ?? (k === n - 1 ? t0 : t1 - (t1 - t0) * f);
          const p = at(t), q = mapper.uv(p, hint), gap = mapper.gap(p, q);
          hint = q;
          if (gap > faceMaxGap) faceMaxGap = gap;
          if (gap > maximumEdgeSurfaceGapMM) maximumEdgeSurfaceGapMM = gap;
          if (gap > limit) { add('geometry', `edge ${e.id} is ${gap.toExponential(2)} mm off the surface of face ${face.id}`); break; }
          if (last) perimeter += dist(last, p);
          last = p;
          // (Each use's last sample is the next one's first: kept once.)
          if (k < samples - 1) { ring.push([q[0] * mapper.ku, q[1] * mapper.kv]); mark.push(k === 0 ? start : null); }
        }
      }
      rings.push(ring); marks.push(mark);
    }
    if (!mapper.closed) {
      // (A curve's chords cut inside its bulge: where the strip between a curve and another edge of the face is thinner
      // than a 9-sample chord's sagitta, the chords cross though the edges do not. Confirm progressively on finer chords
      // up to 512x — sagitta ~2.6e5x smaller, below 1e-6 mm even on micro-offset crescents (#4387) — before reporting.)
      let crossing = ringsCross(rings, marks);
      if (crossing) {
        for (const mult of [8, 64, 512]) {
          crossing = ringsCross(...sampledRings(face, maps, mapper, mult * (SAMPLES_CURVE - 1) + 1));
          if (!crossing) break;
        }
      }
      if (crossing) add('geometry', `face ${face.id}: its loops cross or touch themselves or each other (${crossing})`);
      // A sliver: a planar face whose width (twice its area over its perimeter) is below its edges' tolerance.
      if (mapper.planar && perimeter > 0) {
        facePlanarWidth = planarWidth(rings, perimeter);
        if (facePlanarWidth < faceTol) add('geometry', `face ${face.id} is a sliver (width ${facePlanarWidth.toExponential(2)} mm)`);
      }
    }
    if (ctx && fKey !== undefined && ctx.issueCount() === issuesBefore && issuesBefore < 32) {
      setCachedStrictFace(fKey, faceMaxGap, facePlanarWidth);
    }
  }
  checkCoincidentShellVertices(brep, maps, add, ctx?.vertices);
  checkClosedShellEdgeOnFaceSelfTouch(brep, maps, add);
  checkClosedSolidPinchAndCurvedSelfTouch(brep, maps, add, ctx?.vertices);
  return { maximumEdgeSurfaceGapMM };
}

/**
 * Rejects closed shells where an edge's interior lies strictly inside a non-incident planar face of
 * the same shell (e.g. mirroring a drafted/chamfered body across its neutral plane merges the two
 * coplanar bottom faces while the two drafted walls pinch along a 1D interior edge, #4493).
 */
function checkClosedShellEdgeOnFaceSelfTouch(
  brep: Brep,
  maps: Maps,
  add: (kind: string, detail: string) => void,
): void {
  const faceById = new Map<string, BrepFace>();
  for (let fi = 0; fi < brep.faces.length; fi++) faceById.set(brep.faces[fi].id, brep.faces[fi]);

  for (let si = 0; si < brep.shells.length; si++) {
    const sh = brep.shells[si];
    if (!sh.closed) continue;

    type PlanarFaceInfo = {
      readonly faceId: string;
      readonly origin: Point;
      readonly normal: Point;
      readonly uAxis: Point;
      readonly vAxis: Point;
      readonly tol: number;
      readonly minX: number; readonly minY: number; readonly minZ: number;
      readonly maxX: number; readonly maxY: number; readonly maxZ: number;
      readonly edgeIds: Set<string>;
      readonly outer: XY[];
      readonly inners: XY[][];
    };

    const planarFaces: PlanarFaceInfo[] = [];
    const shellEdges = new Map<string, Brep['edges'][number]>();

    for (let fi = 0; fi < sh.faces.length; fi++) {
      const f = faceById.get(sh.faces[fi]);
      if (!f) continue;
      const edgeIds = new Set<string>();
      let maxFaceEdgeTol = 0;
      for (let li = 0; li < f.loops.length; li++) {
        const lp = maps.loops.get(f.loops[li]);
        if (!lp) continue;
        for (let ci = 0; ci < lp.coedges.length; ci++) {
          const ce = maps.coedges.get(lp.coedges[ci]);
          const e = ce ? maps.edges.get(ce.edge) : undefined;
          if (!e) continue;
          edgeIds.add(e.id);
          if (typeof e.tolerance === 'number' && Number.isFinite(e.tolerance) && e.tolerance > maxFaceEdgeTol) {
            maxFaceEdgeTol = e.tolerance;
          }
          if (!shellEdges.has(e.id)) shellEdges.set(e.id, e);
        }
      }
      if (f.surface.kind !== 'surface') continue;
      const s = f.surface;
      // Detect planar face (either explicit analytic plane or flat degree-1x1 NURBS patch).
      let origin: Point | null = null;
      let normal: Point | null = null;
      const fTol = 1e-6;
      if (f.analytic?.kind === 'plane') {
        origin = f.analytic.origin;
        normal = unit(f.analytic.normal);
      } else if (s.degreeU === 1 && s.degreeV === 1 && s.controlPoints.length >= 2 && s.controlPoints[0].length >= 2) {
        const p00 = s.controlPoints[0][0];
        const p10 = s.controlPoints[s.controlPoints.length - 1][0];
        const p01 = s.controlPoints[0][s.controlPoints[0].length - 1];
        const nVec = cross(sub(p10, p00), sub(p01, p00));
        const nLen = Math.hypot(nVec[0], nVec[1], nVec[2]);
        if (nLen > 1e-12) {
          const candN: Point = [nVec[0] / nLen, nVec[1] / nLen, nVec[2] / nLen];
          let flat = true;
          const flatTol = Math.max(1e-6, fTol);
          outerFlat: for (let r = 0; r < s.controlPoints.length; r++) {
            for (let c = 0; c < s.controlPoints[r].length; c++) {
              if (Math.abs(dot(sub(s.controlPoints[r][c], p00), candN)) > flatTol) {
                flat = false;
                break outerFlat;
              }
            }
          }
          if (flat) { origin = p00; normal = candN; }
        }
      }
      if (!origin || !normal) continue;

      const ref: Point = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const uAxis = unit(cross(normal, ref));
      const vAxis = unit(cross(normal, uAxis));

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let outer: XY[] = [];
      const inners: XY[][] = [];

      for (let li = 0; li < f.loops.length; li++) {
        const lp = maps.loops.get(f.loops[li]);
        if (!lp) continue;
        const poly: XY[] = [];
        for (let ci = 0; ci < lp.coedges.length; ci++) {
          const ce = maps.coedges.get(lp.coedges[ci]);
          const e = ce ? maps.edges.get(ce.edge) : undefined;
          if (!e) continue;
          const [t0, t1] = curveDomain(e.curve);
          const ev = curveEvaluator(e.curve);
          const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 8;
          for (let k = 0; k < steps; k++) {
            const frac = ce!.sense === 'forward' ? k / steps : 1 - k / steps;
            const pt = ev(t0 + (t1 - t0) * frac);
            if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
            if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
            if (pt[2] < minZ) minZ = pt[2]; if (pt[2] > maxZ) maxZ = pt[2];
            const d = sub(pt, origin);
            poly.push([dot(d, uAxis), dot(d, vAxis)]);
          }
        }
        if (poly.length >= 3) {
          if (lp.kind === 'outer') outer = poly;
          else inners.push(poly);
        }
      }
      if (outer.length >= 3) {
        planarFaces.push({
          faceId: f.id, origin, normal, uAxis, vAxis,
          tol: maxFaceEdgeTol > 0 ? maxFaceEdgeTol : 1e-6,
          minX, minY, minZ, maxX, maxY, maxZ, edgeIds, outer, inners,
        });
      }
    }

    if (!planarFaces.length) continue;

    const pointInPoly2D = (px: number, py: number, poly: readonly XY[]): boolean => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1];
        const xj = poly[j][0], yj = poly[j][1];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const minDistSqToPoly2D = (px: number, py: number, poly: readonly XY[]): number => {
      let best = Infinity;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const ax = poly[j][0], ay = poly[j][1];
        const dx = poly[i][0] - ax, dy = poly[i][1] - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 1e-24 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
        const ex = px - (ax + dx * t), ey = py - (ay + dy * t);
        const d2 = ex * ex + ey * ey;
        if (d2 < best) best = d2;
      }
      return best;
    };

    for (const e of shellEdges.values()) {
      const [t0, t1] = curveDomain(e.curve);
      const mid = curveEvaluator(e.curve)(0.5 * (t0 + t1));
      for (let fi = 0; fi < planarFaces.length; fi++) {
        const pf = planarFaces[fi];
        if (pf.edgeIds.has(e.id)) continue;
        const eTolRaw = typeof e.tolerance === 'number' && Number.isFinite(e.tolerance) ? e.tolerance : 1e-6;
        const eTol = Math.max(pf.tol, eTolRaw, 1e-10);
        if (
          mid[0] < pf.minX - eTol || mid[0] > pf.maxX + eTol ||
          mid[1] < pf.minY - eTol || mid[1] > pf.maxY + eTol ||
          mid[2] < pf.minZ - eTol || mid[2] > pf.maxZ + eTol
        ) continue;
        const dVec = sub(mid, pf.origin);
        if (Math.abs(dot(dVec, pf.normal)) > eTol) continue;
        const mu = dot(dVec, pf.uAxis), mv = dot(dVec, pf.vAxis);
        const bndTol = Math.max(eTol * 2, 1e-4);
        const bndTolSq = bndTol * bndTol;
        if (minDistSqToPoly2D(mu, mv, pf.outer) <= bndTolSq) continue;
        if (!pointInPoly2D(mu, mv, pf.outer)) continue;
        let inHole = false;
        for (let hi = 0; hi < pf.inners.length; hi++) {
          if (minDistSqToPoly2D(mu, mv, pf.inners[hi]) <= bndTolSq || pointInPoly2D(mu, mv, pf.inners[hi])) {
            inHole = true;
            break;
          }
        }
        if (!inHole) {
          add('geometry', `shell ${sh.id} self-touches: edge ${e.id} lies on interior of face ${pf.faceId}`);
          return;
        }
      }
    }
  }
}

/**
 * Rejects closed shells whose non-adjacent vertices occupy the same 3D coordinate within vertex tolerance,
 * catching self-touching non-manifold pinches even when intersection curves fit both surfaces accurately.
 */
function checkCoincidentShellVertices(
  brep: Brep,
  maps: Maps,
  add: (kind: string, detail: string) => void,
  vertexMap?: ReadonlyMap<string, BrepVertex>,
): void {
  let vertices = vertexMap;
  if (!vertices) {
    const built = new Map<string, BrepVertex>();
    for (let vi = 0; vi < brep.vertices.length; vi++) {
      const v = brep.vertices[vi];
      built.set(v.id, v);
    }
    vertices = built;
  }
  const faceById = new Map<string, BrepFace>();
  for (let fi = 0; fi < brep.faces.length; fi++) faceById.set(brep.faces[fi].id, brep.faces[fi]);
  for (let si = 0; si < brep.shells.length; si++) {
    const sh = brep.shells[si];
    if (!sh.closed) continue;
    const seenV = new Set<string>();
    const shellVerts: BrepVertex[] = [];
    const seenE = new Set<string>();
    const shellEdges: Brep['edges'][number][] = [];
    for (let fi = 0; fi < sh.faces.length; fi++) {
      const f = faceById.get(sh.faces[fi]);
      if (!f) continue;
      for (let li = 0; li < f.loops.length; li++) {
        const lp = maps.loops.get(f.loops[li]);
        if (!lp) continue;
        for (let ci = 0; ci < lp.coedges.length; ci++) {
          const ce = maps.coedges.get(lp.coedges[ci]);
          const e = ce ? maps.edges.get(ce.edge) : undefined;
          if (!e || seenE.has(e.id)) continue;
          seenE.add(e.id);
          shellEdges.push(e);
          for (let vi = 0; vi < 2; vi++) {
            const vid = e.vertices[vi];
            if (seenV.has(vid)) continue;
            seenV.add(vid);
            const v = vertices.get(vid);
            if (v) shellVerts.push(v);
          }
        }
      }
    }
    shellVerts.sort((a, b) => a.point[0] - b.point[0]);
    for (let i = 0; i < shellVerts.length; i++) {
      const va = shellVerts[i];
      for (let j = i + 1; j < shellVerts.length; j++) {
        const vb = shellVerts[j];
        if (vb.point[0] - va.point[0] > va.tolerance) break;
        if (dist(va.point, vb.point) > Math.min(va.tolerance, vb.tolerance)) continue;
        let connected = false;
        for (let ei = 0; ei < shellEdges.length; ei++) {
          const ev = shellEdges[ei].vertices;
          if ((ev[0] === va.id && ev[1] === vb.id) || (ev[0] === vb.id && ev[1] === va.id)) {
            connected = true;
            break;
          }
        }
        if (!connected) {
          add('geometry', `shell ${sh.id} self-touches at coincident vertices ${va.id} and ${vb.id}`);
          return;
        }
      }
    }
  }
}

const BCG_X_AXIS: Point = [1, 0, 0];
const BCG_Y_AXIS: Point = [0, 1, 0];
const BCG_GRID_3 = [0.2, 0.5, 0.8] as const;

type CurvedCarrier =
  | { readonly kind: 'sphere'; readonly center: Point; readonly radius: number; readonly outward: 1 | -1 }
  | { readonly kind: 'cylinder'; readonly origin: Point; readonly axis: Point; readonly radius: number; readonly outward: 1 | -1 };

function orientedFaceNormalAt(face: BrepFace, pt: Point): Point | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'plane') return unit(a.normal);
    if (a.kind === 'cylinder') {
      const rel = sub(pt, a.origin);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      return pl > 1e-12 ? scale(perp, a.outward / pl) : null;
    }
    if (a.kind === 'sphere') {
      const rel = sub(pt, a.center);
      const rl = Math.hypot(rel[0], rel[1], rel[2]);
      return rl > 1e-12 ? scale(rel, a.outward / rl) : null;
    }
    if (a.kind === 'cone') {
      const rel = sub(pt, a.origin);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      if (!(pl > 1e-12)) return null;
      const er = scale(perp, 1 / pl);
      const raw = sub(scale(er, Math.cos(a.halfAngle)), scale(a.axis, Math.sin(a.halfAngle)));
      return scale(unit(raw), a.outward);
    }
    if (a.kind === 'torus') {
      const rel = sub(pt, a.center);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      if (!(pl > 1e-12)) return null;
      const tc = add(a.center, scale(perp, a.majorRadius / pl));
      const raw = sub(pt, tc);
      const rl = Math.hypot(raw[0], raw[1], raw[2]);
      return rl > 1e-12 ? scale(raw, a.outward / rl) : null;
    }
  }
  if (face.surface.kind !== 'surface') return null;
  const n = normalAt(face, pt);
  if (!n) return null;
  return face.sense === 'forward' ? n : [-n[0], -n[1], -n[2]];
}

function solve3x3(
  a00: number, a01: number, a02: number, b0: number,
  a10: number, a11: number, a12: number, b1: number,
  a20: number, a21: number, a22: number, b2: number,
): Point | null {
  const det =
    a00 * (a11 * a22 - a12 * a21)
    - a01 * (a10 * a22 - a12 * a20)
    + a02 * (a10 * a21 - a11 * a20);
  if (!(Math.abs(det) > 1e-18)) return null;
  const x = (b0 * (a11 * a22 - a12 * a21) - a01 * (b1 * a22 - a12 * b2) + a02 * (b1 * a21 - a11 * b2)) / det;
  const y = (a00 * (b1 * a22 - a12 * b2) - b0 * (a10 * a22 - a12 * a20) + a02 * (a10 * b2 - b1 * a20)) / det;
  const z = (a00 * (a11 * b2 - b1 * a21) - a01 * (a10 * b2 - b1 * a20) + b0 * (a10 * a21 - a11 * a20)) / det;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

function inferCurvedCarrier(face: BrepFace): CurvedCarrier | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'sphere') return { kind: 'sphere', center: a.center, radius: a.radius, outward: a.outward };
    if (a.kind === 'cylinder') return { kind: 'cylinder', origin: a.origin, axis: unit(a.axis), radius: a.radius, outward: a.outward };
    return null;
  }
  if (face.surface.kind !== 'surface' || planeMapper(face) !== null) return null;
  const S = face.surface;
  const at = surfaceEvaluator(S);
  const { u: U, v: V } = surfaceDomain(S);
  const ptAt = (fu: number, fv: number): Point => at(U[0] + (U[1] - U[0]) * fu, V[0] + (V[1] - V[0]) * fv);
  const pMid = ptAt(0.5, 0.5);
  const nMid = orientedFaceNormalAt(face, pMid);
  if (!nMid) return null;

  if (S.degreeU === 1 || S.degreeV === 1) {
    const alongV = S.degreeV === 1;
    const r1 = alongV ? sub(ptAt(0.25, 0.8), ptAt(0.25, 0.2)) : sub(ptAt(0.8, 0.25), ptAt(0.2, 0.25));
    const r2 = alongV ? sub(ptAt(0.75, 0.8), ptAt(0.75, 0.2)) : sub(ptAt(0.8, 0.75), ptAt(0.2, 0.75));
    const l1 = Math.hypot(r1[0], r1[1], r1[2]), l2 = Math.hypot(r2[0], r2[1], r2[2]);
    if (l1 > 1e-9 && l2 > 1e-9) {
      const ax: Point = [r1[0] / l1, r1[1] / l1, r1[2] / l1];
      const ax2: Point = [r2[0] / l2, r2[1] / l2, r2[2] / l2];
      const cx = cross(ax, ax2);
      if (Math.hypot(cx[0], cx[1], cx[2]) <= 1e-5) {
        const ref = Math.abs(ax[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
        const e1 = unit(cross(ax, ref)), e2 = unit(cross(ax, e1));
        const q0 = alongV ? ptAt(0.15, 0.5) : ptAt(0.5, 0.15);
        const q1 = alongV ? ptAt(0.5, 0.5) : ptAt(0.5, 0.5);
        const q2 = alongV ? ptAt(0.85, 0.5) : ptAt(0.5, 0.85);
        const x1 = dot(sub(q1, q0), e1), y1 = dot(sub(q1, q0), e2);
        const x2 = dot(sub(q2, q0), e1), y2 = dot(sub(q2, q0), e2);
        const d2 = 2 * (x1 * y2 - y1 * x2);
        if (Math.abs(d2) > 1e-12) {
          const s1 = x1 * x1 + y1 * y1, s2 = x2 * x2 + y2 * y2;
          const ux = (s1 * y2 - y1 * s2) / d2, uy = (x1 * s2 - s1 * x2) / d2;
          const r = Math.hypot(ux, uy);
          const origin = add(q0, add(scale(e1, ux), scale(e2, uy)));
          let ok = r > 1e-9;
          const fitTol = 1e-5 * Math.max(1, r);
          for (let gi = 0; gi < BCG_GRID_3.length && ok; gi++) {
            for (let gj = 0; gj < BCG_GRID_3.length; gj++) {
              const gp = ptAt(BCG_GRID_3[gi], BCG_GRID_3[gj]);
              const d = sub(gp, origin);
              const perp = sub(d, scale(ax, dot(d, ax)));
              if (Math.abs(Math.hypot(perp[0], perp[1], perp[2]) - r) > fitTol) { ok = false; break; }
            }
          }
          if (ok) {
            const relMid = sub(pMid, origin);
            const perpMid = sub(relMid, scale(ax, dot(relMid, ax)));
            const outward: 1 | -1 = dot(nMid, perpMid) >= 0 ? 1 : -1;
            return { kind: 'cylinder', origin, axis: ax, radius: r, outward };
          }
        }
      }
    }
  }

  const p0 = ptAt(0.15, 0.2), p1 = ptAt(0.85, 0.2), p2 = ptAt(0.2, 0.85), p3 = ptAt(0.65, 0.6);
  const n0 = dot(p0, p0);
  const d1 = sub(p1, p0), d2 = sub(p2, p0), d3 = sub(p3, p0);
  const center = solve3x3(
    2 * d1[0], 2 * d1[1], 2 * d1[2], dot(p1, p1) - n0,
    2 * d2[0], 2 * d2[1], 2 * d2[2], dot(p2, p2) - n0,
    2 * d3[0], 2 * d3[1], 2 * d3[2], dot(p3, p3) - n0,
  );
  if (center) {
    const r = dist(p0, center);
    let ok = r > 1e-9;
    const fitTol = 1e-5 * Math.max(1, r);
    for (let gi = 0; gi < BCG_GRID_3.length && ok; gi++) {
      for (let gj = 0; gj < BCG_GRID_3.length; gj++) {
        if (Math.abs(dist(ptAt(BCG_GRID_3[gi], BCG_GRID_3[gj]), center) - r) > fitTol) { ok = false; break; }
      }
    }
    if (ok) {
      const outward: 1 | -1 = dot(nMid, sub(pMid, center)) >= 0 ? 1 : -1;
      return { kind: 'sphere', center, radius: r, outward };
    }
  }
  return null;
}

function minDistToFaceBoundaryEdges(face: BrepFace, pt: Point, maps: Maps): number {
  let best = Infinity;
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const d = segmentDistance(pt, prev, cur);
        if (d < best) best = d;
        prev = cur;
      }
    }
  }
  return best;
}

function pointInPolyEvenOdd2D(px: number, py: number, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointOnTrimmedSphereFace(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'sphere' }>,
  pt: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): boolean {
  if (Math.abs(dist(pt, carrier.center) - carrier.radius) > tol * 4) return false;
  if (face.loops.length === 0) return true;
  if (minDistToFaceBoundaryEdges(face, pt, maps) <= bndTol) return true;
  if (face.surface.kind !== 'surface') return false;
  const mapper = surfaceMapper(face);
  const q = mapper.uv(pt, null);
  if (mapper.gap(pt, q) > Math.max(tol * 4, 1e-5)) return false;

  const n3 = unit(sub(pt, carrier.center));
  const ref = Math.abs(n3[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
  const e1 = unit(cross(n3, ref));
  const e2 = unit(cross(n3, e1));
  let outer: XY[] = [];
  const inners: XY[][] = [];
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    const poly: XY[] = [];
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = 16;
      for (let k = 0; k < steps; k++) {
        const frac = ce!.sense === 'forward' ? k / steps : 1 - k / steps;
        const p = ev(t0 + (t1 - t0) * frac);
        const dir = unit(sub(p, carrier.center));
        const denom = Math.max(1e-9, 1 + dot(dir, n3));
        poly.push([dot(dir, e1) / denom, dot(dir, e2) / denom]);
      }
    }
    if (poly.length >= 3) {
      if (lp.kind === 'outer') outer = poly;
      else inners.push(poly);
    }
  }
  if (outer.length < 3) return false;
  const anti = sub(carrier.center, scale(n3, carrier.radius));
  const antiOnPatch = mapper.gap(anti, mapper.uv(anti, null)) <= Math.max(tol * 16, 1e-4 * carrier.radius);
  if (!antiOnPatch) {
    if (!pointInPolyEvenOdd2D(0, 0, outer)) return false;
    for (let hi = 0; hi < inners.length; hi++) {
      if (pointInPolyEvenOdd2D(0, 0, inners[hi])) return false;
    }
    return true;
  }
  // When the antipode lies on the same single-patch sphere, outside the outer loop in stereographic coordinates
  // corresponds to containing the antipode; test even-odd parity relative to the antipode's exterior.
  let parity = !pointInPolyEvenOdd2D(0, 0, outer);
  for (let hi = 0; hi < inners.length; hi++) {
    if (pointInPolyEvenOdd2D(0, 0, inners[hi])) parity = !parity;
  }
  return parity;
}

function pointOnTrimmedCylinderFace(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'cylinder' }>,
  pt: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): boolean {
  const rel = sub(pt, carrier.origin);
  const zP = dot(rel, carrier.axis);
  const rVec = sub(rel, scale(carrier.axis, zP));
  const rl = Math.hypot(rVec[0], rVec[1], rVec[2]);
  if (Math.abs(rl - carrier.radius) > tol * 4 || !(rl > 1e-12)) return false;
  if (minDistToFaceBoundaryEdges(face, pt, maps) <= bndTol) return true;
  const e1 = scale(rVec, 1 / rl);
  const e2 = cross(carrier.axis, e1);
  let inside = false;
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      let dPrev = sub(prev, carrier.origin);
      let zPrev = dot(dPrev, carrier.axis);
      let thPrev = Math.atan2(dot(dPrev, e2), dot(dPrev, e1));
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const dCur = sub(cur, carrier.origin);
        const zCur = dot(dCur, carrier.axis);
        const thCur = Math.atan2(dot(dCur, e2), dot(dCur, e1));
        if (Math.abs(thPrev) < 1.5 && Math.abs(thCur) < 1.5 && (thPrev > 0) !== (thCur > 0)) {
          const zCross = zPrev + ((zCur - zPrev) * -thPrev) / (thCur - thPrev);
          if (zCross > zP) inside = !inside;
        }
        prev = cur;
        dPrev = dCur;
        zPrev = zCur;
        thPrev = thCur;
      }
    }
  }
  return inside;
}

function cylinderGeneratorIntervals(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'cylinder' }>,
  p0: Point,
  axis: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): [number, number][] {
  const rel0 = sub(p0, carrier.origin);
  const rVec0 = sub(rel0, scale(carrier.axis, dot(rel0, carrier.axis)));
  const rl0 = Math.hypot(rVec0[0], rVec0[1], rVec0[2]);
  if (!(rl0 > 1e-12)) return [];
  const e1 = scale(rVec0, 1 / rl0);
  const e2 = cross(axis, e1);
  const angTol = Math.max(bndTol / Math.max(carrier.radius, 1e-6), 1e-5);
  const stations: number[] = [];

  if (face.surface.kind === 'surface') {
    let tMin = Infinity, tMax = -Infinity;
    const cps = face.surface.controlPoints;
    for (let ri = 0; ri < cps.length; ri++) {
      const row = cps[ri];
      for (let ci = 0; ci < row.length; ci++) {
        const t = dot(sub(row[ci], p0), axis);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }
    if (tMin < tMax) {
      stations.push(tMin);
      stations.push(tMax);
    }
  }

  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      let dPrev = sub(prev, carrier.origin);
      let thPrev = Math.atan2(dot(dPrev, e2), dot(dPrev, e1));
      let tPrev = dot(sub(prev, p0), axis);
      if (Math.abs(thPrev) <= angTol) stations.push(tPrev);
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const dCur = sub(cur, carrier.origin);
        const thCur = Math.atan2(dot(dCur, e2), dot(dCur, e1));
        const tCur = dot(sub(cur, p0), axis);
        if (Math.abs(thCur) <= angTol) stations.push(tCur);
        if (Math.abs(thPrev) < 1.5 && Math.abs(thCur) < 1.5 && (thPrev > 0) !== (thCur > 0)) {
          stations.push(tPrev + ((tCur - tPrev) * -thPrev) / (thCur - thPrev));
        }
        prev = cur;
        dPrev = dCur;
        thPrev = thCur;
        tPrev = tCur;
      }
    }
  }
  if (stations.length < 2) return [];
  stations.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i], b = stations[i + 1];
    if (b - a <= bndTol) continue;
    const mid = add(p0, scale(axis, 0.5 * (a + b)));
    if (!pointOnTrimmedCylinderFace(face, carrier, mid, maps, tol, bndTol)) continue;
    if (out.length > 0 && Math.abs(out[out.length - 1][1] - a) <= bndTol) {
      out[out.length - 1][1] = b;
    } else {
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Rejects closed solid bodies that contain:
 *  (1) a single-loop non-manifold pinch vertex (4+ non-seam coedge incidences in one loop separating
 *      anti-normal walls or same-side pinched sectors, #4689), or
 *  (2) an interior line/point self-contact between non-adjacent curved surfaces of the same solid body
 *      (e.g. off-seam internally tangent cylinders or internally tangent outer/cavity spheres, #4689).
 * Open sheet bodies (D194) and general bodies (#9) are intentionally excluded.
 */
function checkClosedSolidPinchAndCurvedSelfTouch(
  brep: Brep,
  maps: Maps,
  report: (kind: string, detail: string) => void,
  vertexMap?: ReadonlyMap<string, BrepVertex>,
): void {
  let vertices = vertexMap;
  if (!vertices) {
    const built = new Map<string, BrepVertex>();
    for (let vi = 0; vi < brep.vertices.length; vi++) built.set(brep.vertices[vi].id, brep.vertices[vi]);
    vertices = built;
  }
  const shellById = new Map<string, Brep['shells'][number]>();
  for (let si = 0; si < brep.shells.length; si++) shellById.set(brep.shells[si].id, brep.shells[si]);
  const faceById = new Map<string, BrepFace>();
  for (let fi = 0; fi < brep.faces.length; fi++) faceById.set(brep.faces[fi].id, brep.faces[fi]);

  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const body = brep.bodies[bi];
    if (body.kind !== 'solid') continue;
    const bodyShells: Brep['shells'][number][] = [];
    let allClosed = body.shells.length > 0;
    for (let si = 0; si < body.shells.length; si++) {
      const sh = shellById.get(body.shells[si]);
      if (!sh || !sh.closed) { allClosed = false; break; }
      bodyShells.push(sh);
    }
    if (!allClosed) continue;

    // 1. Single-loop non-manifold pinch detection on each closed shell of the solid body.
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      const loopToFace = new Map<string, BrepFace>();
      const endingAt = new Map<string, BrepCoedge[]>();
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f) continue;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp) continue;
          loopToFace.set(lp.id, f);
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            const e = ce ? maps.edges.get(ce.edge) : undefined;
            if (!ce || !e) continue;
            const endVid = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
            const list = endingAt.get(endVid);
            if (list) list.push(ce);
            else endingAt.set(endVid, [ce]);
          }
        }
      }

      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f) continue;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp || lp.coedges.length < 4) continue;
          const edgeUses = new Map<string, number>();
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (ce) edgeUses.set(ce.edge, (edgeUses.get(ce.edge) ?? 0) + 1);
          }
          const nonSeamEndCount = new Map<string, number>();
          let hasRepeat = false;
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (!ce || (edgeUses.get(ce.edge) ?? 0) >= 2) continue;
            const e = maps.edges.get(ce.edge);
            if (!e) continue;
            const endVid = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
            const nextCount = (nonSeamEndCount.get(endVid) ?? 0) + 1;
            nonSeamEndCount.set(endVid, nextCount);
            if (nextCount >= 2) hasRepeat = true;
          }
          if (!hasRepeat) continue;

          for (const [vid, passes] of nonSeamEndCount) {
            if (passes < 2) continue;
            if (passes >= 3) {
              report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
              return;
            }
            const incoming = endingAt.get(vid);
            const vObj = vertices.get(vid);
            if (!incoming || !vObj) continue;
            let startCe: BrepCoedge | undefined;
            for (let ii = 0; ii < incoming.length; ii++) {
              const cand = incoming[ii];
              if (cand.loop === lp.id && (edgeUses.get(cand.edge) ?? 0) < 2) {
                startCe = cand;
                break;
              }
            }
            if (!startCe) continue;

            const fan: { readonly coedge: BrepCoedge; readonly face: BrepFace }[] = [];
            let cur: BrepCoedge | undefined = startCe;
            let guard = 0;
            while (cur && guard <= incoming.length) {
              const owner = loopToFace.get(cur.loop);
              if (!owner) { fan.length = 0; break; }
              fan.push({ coedge: cur, face: owner });
              guard++;
              const out = maps.coedges.get(cur.next);
              cur = out?.twin ? maps.coedges.get(out.twin) : undefined;
              if (cur === startCe) break;
            }
            if (cur !== startCe || fan.length < 3) continue;

            const runs: BrepFace[][] = [];
            let currentRun: BrepFace[] | null = null;
            for (let k = 0; k < fan.length; k++) {
              const entry = fan[k];
              if (entry.coedge.loop === lp.id && (edgeUses.get(entry.coedge.edge) ?? 0) < 2) {
                if (currentRun && currentRun.length > 0) runs.push(currentRun);
                currentRun = [];
              } else if (currentRun) {
                if (currentRun.length === 0 || currentRun[currentRun.length - 1] !== entry.face) {
                  currentRun.push(entry.face);
                }
              }
            }
            if (currentRun && currentRun.length > 0) runs.push(currentRun);
            if (runs.length < 2) continue;

            const vPt = vObj.point;
            const nf = orientedFaceNormalAt(f, vPt);
            const fPlanar = f.analytic?.kind === 'plane' || (f.surface.kind === 'surface' && planeMapper(f) !== null);
            if (nf) {
              // Exclude multi-patch smooth carrier seams (e.g. a hole touching a sphere's meridian seam, #798).
              let nonSeamRuns = 0;
              for (let ri = 0; ri < runs.length; ri++) {
                const run = runs[ri];
                let allSameSmoothCarrier = run.length > 0;
                for (let gi = 0; gi < run.length; gi++) {
                  const g = run[gi];
                  const gPlanar = g.analytic?.kind === 'plane' || (g.surface.kind === 'surface' && planeMapper(g) !== null);
                  const ng = orientedFaceNormalAt(g, vPt);
                  if (g === f || gPlanar !== fPlanar || !ng || dot(nf, ng) <= 1 - 1e-3) {
                    allSameSmoothCarrier = false;
                    break;
                  }
                }
                if (!allSameSmoothCarrier) nonSeamRuns++;
              }
              if (nonSeamRuns < 2) continue;
            }

            // Anti-normal wall sectors across the pinch (0-thickness internal tangency or joined external tangency).
            let antiNormal = false;
            for (let g0i = 0; g0i < runs[0].length && !antiNormal; g0i++) {
              const n0 = orientedFaceNormalAt(runs[0][g0i], vPt);
              if (!n0) continue;
              for (let g1i = 0; g1i < runs[1].length; g1i++) {
                const n1 = orientedFaceNormalAt(runs[1][g1i], vPt);
                if (n1 && dot(n0, n1) < -0.95) {
                  antiNormal = true;
                  break;
                }
              }
            }
            if (antiNormal) {
              report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
              return;
            }

            // On a planar face with no transverse edge leaving f at vid (fan.length === 4, non-facet sectors),
            // only a two-sided stepped G1 boss (one wall sector strictly above f and the other strictly below f)
            // is a 2-manifold solid; same-side pinches are non-manifold.
            let hasFacetSector = false;
            for (let ri = 0; ri < 2 && !hasFacetSector; ri++) {
              for (let gi = 0; gi < runs[ri].length; gi++) {
                if (runs[ri][gi].surface.kind === 'facets') { hasFacetSector = true; break; }
              }
            }
            if (fPlanar && nf && fan.length === 4 && !hasFacetSector) {
              const vTol = Math.max(vObj.tolerance * 4, 1e-5);
              let run0Pos = false, run0Neg = false, run1Pos = false, run1Neg = false;
              for (let ri = 0; ri < 2; ri++) {
                const run = runs[ri];
                for (let gi = 0; gi < run.length; gi++) {
                  const g = run[gi];
                  for (let gli = 0; gli < g.loops.length; gli++) {
                    const glp = maps.loops.get(g.loops[gli]);
                    if (!glp) continue;
                    for (let gci = 0; gci < glp.coedges.length; gci++) {
                      const gce = maps.coedges.get(glp.coedges[gci]);
                      const ge = gce ? maps.edges.get(gce.edge) : undefined;
                      if (!ge) continue;
                      for (let evi = 0; evi < 2; evi++) {
                        const gv = vertices.get(ge.vertices[evi]);
                        if (!gv || gv.id === vid) continue;
                        const h = dot(sub(gv.point, vPt), nf);
                        if (h > vTol) { if (ri === 0) run0Pos = true; else run1Pos = true; }
                        else if (h < -vTol) { if (ri === 0) run0Neg = true; else run1Neg = true; }
                      }
                    }
                  }
                }
              }
              const oppositeHalfSpaces =
                (run0Pos && !run0Neg && run1Neg && !run1Pos)
                || (run0Neg && !run0Pos && run1Pos && !run1Neg);
              if (!oppositeHalfSpaces) {
                report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
                return;
              }
            }
          }
        }
      }
    }

    // 2. Non-adjacent curved surface interior line/point self-contact across all shells of the solid body.
    type CurvedFaceInfo = {
      readonly face: BrepFace;
      readonly carrier: CurvedCarrier;
      readonly edgeIds: Set<string>;
      readonly vertIds: Set<string>;
      readonly tol: number;
      readonly minX: number; readonly minY: number; readonly minZ: number;
      readonly maxX: number; readonly maxY: number; readonly maxZ: number;
    };
    const curvedFaces: CurvedFaceInfo[] = [];
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f || f.surface.kind !== 'surface') continue;
        const carrier = inferCurvedCarrier(f);
        if (!carrier) continue;
        const edgeIds = new Set<string>();
        const vertIds = new Set<string>();
        let maxTol = 1e-6;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp) continue;
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            const e = ce ? maps.edges.get(ce.edge) : undefined;
            if (!e) continue;
            edgeIds.add(e.id);
            vertIds.add(e.vertices[0]);
            vertIds.add(e.vertices[1]);
            if (typeof e.tolerance === 'number' && Number.isFinite(e.tolerance) && e.tolerance > maxTol) {
              maxTol = e.tolerance;
            }
          }
        }
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        const cps = f.surface.controlPoints;
        for (let ri = 0; ri < cps.length; ri++) {
          const row = cps[ri];
          for (let ci = 0; ci < row.length; ci++) {
            const p = row[ci];
            if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
            if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
          }
        }
        curvedFaces.push({ face: f, carrier, edgeIds, vertIds, tol: maxTol, minX, minY, minZ, maxX, maxY, maxZ });
      }
    }

    for (let i = 0; i < curvedFaces.length; i++) {
      const A = curvedFaces[i];
      for (let j = i + 1; j < curvedFaces.length; j++) {
        const B = curvedFaces[j];
        if (A.carrier.kind !== B.carrier.kind) continue;
        const pTol = Math.max(A.tol, B.tol, 1e-6);
        if (
          A.maxX + pTol < B.minX || B.maxX + pTol < A.minX
          || A.maxY + pTol < B.minY || B.maxY + pTol < A.minY
          || A.maxZ + pTol < B.minZ || B.maxZ + pTol < A.minZ
        ) continue;
        let sharesEdge = false;
        for (const eid of A.edgeIds) {
          if (B.edgeIds.has(eid)) { sharesEdge = true; break; }
        }
        if (sharesEdge) continue;
        const bndTol = Math.max(pTol * 4, 1e-5);

        if (A.carrier.kind === 'sphere' && B.carrier.kind === 'sphere') {
          const cA = A.carrier.center, cB = B.carrier.center;
          const rA = A.carrier.radius, rB = B.carrier.radius;
          const diff = sub(cB, cA);
          const d = Math.hypot(diff[0], diff[1], diff[2]);
          if (d <= pTol) continue;
          const extTan = Math.abs(d - (rA + rB)) <= pTol;
          const intTan = Math.abs(d - Math.abs(rA - rB)) <= pTol;
          if (!extTan && !intTan) continue;
          const dir: Point = [diff[0] / d, diff[1] / d, diff[2] / d];
          const sgn = extTan || rA >= rB ? 1 : -1;
          const P = add(cA, scale(dir, sgn * rA));
          const nA = scale(dir, sgn * A.carrier.outward);
          const nB = scale(dir, (extTan ? -1 : sgn) * B.carrier.outward);
          if (dot(nA, nB) >= -0.95) continue;
          let atSharedVertex = false;
          for (const vid of A.vertIds) {
            if (!B.vertIds.has(vid)) continue;
            const sv = vertices.get(vid);
            if (sv && dist(sv.point, P) <= bndTol) { atSharedVertex = true; break; }
          }
          if (atSharedVertex) continue;
          if (
            pointOnTrimmedSphereFace(A.face, A.carrier, P, maps, pTol, bndTol)
            && pointOnTrimmedSphereFace(B.face, B.carrier, P, maps, pTol, bndTol)
          ) {
            report('geometry', `body ${body.id} self-touches at (${+P[0].toFixed(4)}, ${+P[1].toFixed(4)}, ${+P[2].toFixed(4)}) between non-adjacent spherical faces ${A.face.id} and ${B.face.id}`);
            return;
          }
        } else if (A.carrier.kind === 'cylinder' && B.carrier.kind === 'cylinder') {
          const axA = A.carrier.axis, axB = B.carrier.axis;
          const axCross = cross(axA, axB);
          if (Math.hypot(axCross[0], axCross[1], axCross[2]) > 1e-4) continue;
          const diff = sub(B.carrier.origin, A.carrier.origin);
          const dPerp = sub(diff, scale(axA, dot(diff, axA)));
          const D = Math.hypot(dPerp[0], dPerp[1], dPerp[2]);
          if (D <= pTol) continue;
          const rA = A.carrier.radius, rB = B.carrier.radius;
          if (Math.abs(D - Math.abs(rA - rB)) > pTol) continue;
          const ux: Point = [dPerp[0] / D, dPerp[1] / D, dPerp[2] / D];
          const sgn = rA >= rB ? 1 : -1;
          const p0 = add(A.carrier.origin, scale(ux, sgn * rA));
          const nA = scale(ux, sgn * A.carrier.outward);
          const nB = scale(ux, sgn * B.carrier.outward);
          if (dot(nA, nB) >= -0.95) continue;
          const ia = cylinderGeneratorIntervals(A.face, A.carrier, p0, axA, maps, pTol, bndTol);
          if (!ia.length) continue;
          const ib = cylinderGeneratorIntervals(B.face, B.carrier, p0, axA, maps, pTol, bndTol);
          if (!ib.length) continue;
          for (let ai = 0; ai < ia.length; ai++) {
            for (let bi2 = 0; bi2 < ib.length; bi2++) {
              const lo = ia[ai][0] > ib[bi2][0] ? ia[ai][0] : ib[bi2][0];
              const hi = ia[ai][1] < ib[bi2][1] ? ia[ai][1] : ib[bi2][1];
              if (hi - lo <= bndTol) continue;
              const P = add(p0, scale(axA, 0.5 * (lo + hi)));
              let atSharedVertex = false;
              for (const vid of A.vertIds) {
                if (!B.vertIds.has(vid)) continue;
                const sv = vertices.get(vid);
                if (sv && dist(sv.point, P) <= bndTol) { atSharedVertex = true; break; }
              }
              if (atSharedVertex) continue;
              report('geometry', `body ${body.id} self-touches along tangent generator through (${+P[0].toFixed(4)}, ${+P[1].toFixed(4)}, ${+P[2].toFixed(4)}) between non-adjacent cylindrical faces ${A.face.id} and ${B.face.id}`);
              return;
            }
          }
        }
      }
    }
  }
}

/** Returns the first closed-solid non-manifold loop pinch or non-adjacent curved surface self-contact detail, or null if manifold. */
export function closedSolidPinchOrSelfTouchIssue(brep: Brep): string | null {
  let hasClosedSolid = false;
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    if (brep.bodies[bi].kind === 'solid') { hasClosedSolid = true; break; }
  }
  if (!hasClosedSolid || brep.faces.length < 2) return null;
  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
  const coedges = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedges.set(brep.coedges[i].id, brep.coedges[i]);
  const edges = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < brep.edges.length; i++) edges.set(brep.edges[i].id, brep.edges[i]);
  const vertices = new Map<string, Brep['vertices'][number]>();
  for (let i = 0; i < brep.vertices.length; i++) vertices.set(brep.vertices[i].id, brep.vertices[i]);
  let issue: string | null = null;
  checkClosedSolidPinchAndCurvedSelfTouch(
    brep,
    { loops, coedges, edges },
    (_kind, detail) => {
      if (issue === null) issue = detail;
    },
    vertices,
  );
  return issue;
}

/** Returns the first closed-shell non-incident edge lying on the interior of a planar face, or null if manifold. */
export function edgeOnFaceShellSelfTouchIssue(brep: Brep): string | null {
  if (!brep.shells.some(s => s.closed) || brep.faces.length < 4) return null;
  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
  const coedges = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedges.set(brep.coedges[i].id, brep.coedges[i]);
  const edges = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < brep.edges.length; i++) edges.set(brep.edges[i].id, brep.edges[i]);
  const vertices = new Map<string, Brep['vertices'][number]>();
  for (let i = 0; i < brep.vertices.length; i++) vertices.set(brep.vertices[i].id, brep.vertices[i]);
  let issue: string | null = null;
  checkClosedShellEdgeOnFaceSelfTouch(
    brep,
    { loops, coedges, edges, vertices } as Parameters<typeof checkClosedShellEdgeOnFaceSelfTouch>[1],
    (_kind, detail) => {
      if (issue === null) issue = detail;
    },
  );
  return issue;
}

/** Returns the first closed-shell coincident non-adjacent vertex self-touch detail, or null if manifold. */
export function coincidentShellVertexIssue(brep: Brep): string | null {
  if (brep.shells.length === 1 && brep.shells[0].closed) {
    const verts = brep.vertices;
    const n = verts.length;
    if (n < 2) return null;
    const sorted = verts.slice().sort((a, b) => a.point[0] - b.point[0]);
    let hasCoincident = false;
    outer: for (let i = 0; i < n; i++) {
      const va = sorted[i];
      const ax = va.point[0], ay = va.point[1], az = va.point[2], ta = va.tolerance;
      for (let j = i + 1; j < n; j++) {
        const vb = sorted[j];
        const dx = vb.point[0] - ax;
        if (dx > ta) break;
        const tol = ta < vb.tolerance ? ta : vb.tolerance;
        if (dx <= tol) {
          const dy = vb.point[1] - ay, dz = vb.point[2] - az;
          if (dx * dx + dy * dy + dz * dz <= tol * tol) {
            hasCoincident = true;
            break outer;
          }
        }
      }
    }
    if (!hasCoincident) return null;
  }
  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
  const coedges = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedges.set(brep.coedges[i].id, brep.coedges[i]);
  const edges = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < brep.edges.length; i++) edges.set(brep.edges[i].id, brep.edges[i]);
  let issue: string | null = null;
  checkCoincidentShellVertices(brep, { loops, coedges, edges }, (_kind, detail) => {
    if (issue === null) issue = detail;
  });
  return issue;
}

/**
 * A face of one loop of two edges joining the same two vertices that lie within 1e-2 of their chord of each other, one
 * of them a seam to a face tangent to it (normals within 1e-4 rad at its middle).
 */
function lensGap(
  brep: Brep,
  face: Brep['faces'][number],
  maps: Maps,
  faceByLoop: ReadonlyMap<string, BrepFace>,
  coedgesByEdge: ReadonlyMap<string, readonly BrepCoedge[]>,
): { gap: number; chord: number } | null {
  if (face.loops.length !== 1) return null;
  const loop = maps.loops.get(face.loops[0]);
  if (!loop || loop.coedges.length !== 2) return null;
  const c0 = maps.coedges.get(loop.coedges[0]), c1 = maps.coedges.get(loop.coedges[1]);
  const e1 = c0 ? maps.edges.get(c0.edge) : undefined, e2 = c1 ? maps.edges.get(c1.edge) : undefined;
  if (!e1 || !e2 || e1 === e2) return null;
  const [d1, d2] = [curveDomain(e1.curve), curveDomain(e2.curve)], a1 = curveEvaluator(e1.curve), a2 = curveEvaluator(e2.curve);
  const p = a1(d1[0]), q = a1(d1[1]), chord = dist(p, q);
  if (!(chord > 0)) return null;
  const along: Point[] = [];
  for (let k = 0; k <= 64; k++) along.push(a2(d2[0] + (d2[1] - d2[0]) * k / 64));
  let gap = 0;
  for (let k = 1; k < 16; k++) {
    const x = a1(d1[0] + (d1[1] - d1[0]) * k / 16);
    let best = Infinity; for (let j = 0; j + 1 < along.length; j++) best = Math.min(best, segmentDistance(x, along[j], along[j + 1]));
    gap = Math.max(gap, best);
    if (gap >= 1e-2 * chord) return null;
  }
  const facePlanar = planeMapper(face) !== null;
  const seam = [e1, e2].some(e => {
    const other = otherAdjacentFace(e.id, face, faceByLoop, coedgesByEdge);
    if (!other || other.surface.kind === 'facets' || face.surface.kind === 'facets') return false;
    // A planar face meeting a curved surface (e.g. a planar cap tangent to a rolling-ball fillet) is a
    // real G1 transition between two distinct surfaces, never a D102 seam between patches of one smooth surface (#4394).
    if (facePlanar !== (planeMapper(other) !== null)) return false;
    const [t0, t1] = curveDomain(e.curve), x = curveEvaluator(e.curve)((t0 + t1) / 2), n1 = normalAt(face, x), n2 = normalAt(other, x);
    return !!n1 && !!n2 && Math.acos(Math.min(1, Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]))) < 1e-4;
  });
  return seam ? { gap, chord } : null;
}
/** A face's unit normal (either way) at its point nearest x: a plane's, else by differences at its parameters there. */
function normalAt(face: Brep['faces'][number], x: Point): Point | null {
  const S = face.surface as Surface, plane = planeMapper(face);
  if (plane) { const [[p00, p01], [p10]] = S.controlPoints, n = cross(sub(p10, p00), sub(p01, p00)), l = Math.hypot(n[0], n[1], n[2]); return l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : null; }
  const q = surfaceMapper(face).uv(x, null), at = surfaceEvaluator(S), { u: U, v: V } = surfaceDomain(S), hu = 1e-6 * (U[1] - U[0]), hv = 1e-6 * (V[1] - V[0]);
  const ua = Math.min(U[1], q[0] + hu), ub = Math.max(U[0], q[0] - hu), va = Math.min(V[1], q[1] + hv), vb = Math.max(V[0], q[1] - hv);
  const du = sub(at(ua, q[1]), at(ub, q[1])), dv = sub(at(q[0], va), at(q[0], vb)), n = cross(du, dv), l = Math.hypot(n[0], n[1], n[2]);
  return l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : null;
}
function segmentDistance(x: Point, a: Point, b: Point): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x[0] - a[0]) * d[0] + (x[1] - a[1]) * d[1] + (x[2] - a[2]) * d[2]) / l2)) : 0;
  return Math.hypot(x[0] - a[0] - t * d[0], x[1] - a[1] - t * d[1], x[2] - a[2] - t * d[2]);
}

/** A face's loops in its parameters, `curveSamples` samples along each curved edge use (a line: its ends and middle). */
function sampledRings(face: BrepFace, maps: Maps, mapper: Mapper, curveSamples: number): [XY[][], (string | null)[][]] {
  const rings: XY[][] = [], marks: (string | null)[][] = [];
  for (const lid of face.loops) {
    const loop = maps.loops.get(lid); if (!loop) continue;
    const ring: XY[] = [], mark: (string | null)[] = [];
    for (const cid of loop.coedges) {
      const c = maps.coedges.get(cid), e = c && maps.edges.get(c.edge); if (!c || !e) continue;
      const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve), n = e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? SAMPLES_LINE : curveSamples;
      const stations = mapper.planar ? rationalEdgeStations(e.curve, n) : undefined;
      const samples = stations?.length ?? n;
      let hint: XY | null = null;
      for (let k = 0; k < samples - 1; k++) {
        const f = k / (n - 1);
        const t = c.sense === 'forward' ? stations?.[k] ?? t0 + (t1 - t0) * f : stations?.[samples - 1 - k] ?? t1 - (t1 - t0) * f;
        const q = mapper.uv(at(t), hint);
        hint = q; ring.push([q[0] * mapper.ku, q[1] * mapper.kv]); mark.push(k === 0 ? (c.sense === 'forward' ? e.vertices[0] : e.vertices[1]) : null);
      }
    }
    rings.push(ring); marks.push(mark);
  }
  return [rings, marks];
}
/**
 * A description of the first contact between segments of the rings that are not neighbours in one ring (a
 * crossing, or a touch: a loop through one point twice, two loops meeting), or null. Consecutive repeated
 * points are dropped first. `marks`: the B-rep vertex at each ring point (a coedge's start), else null.
 *
 * One touch is a face's own shape, not a fault: two segments meeting at their ends where these are one B-rep vertex,
 * passed twice — a loop through it twice (a disc tangent to the face's side leaves a crescent ring, as prismatic
 * solids make them), or a hole touching its outer loop there. Decided by the vertex's identity, never by nearness, and
 * only where the two passes do not cross there (their rays do not alternate about it) and the segments do not run
 * along each other. A vertex passed three times or more stays a touch. (D194: L4 fuzz 35 and 149.)
 *
 * Nor is a cusp: a vertex where the loop turns back on itself, its two curves leaving it tangent on one side (a wall
 * tangent inside a rounded corner, a circle inside another). The curves meet only there, but the chords of the flatter
 * one cut the other a third of a chord or so from the vertex at every sampling, so a contact between segments on
 * either side of a cusp, both within four chords of it, is its shape. (D274: the commutativity check's 20261024 #165 and
 * 20261023 #170.)
 */
function ringsCross(rings: readonly XY[][], marks: readonly (readonly (string | null)[])[]): string | null {
  const segs: Seg[] = [], passes = new Map<string, { prev: XY; at: XY; next: XY }[]>(), cusps: Cusp[] = [];
  rings.forEach((raw, ri) => {
    const r: XY[] = [], ids: (string | null)[] = [];
    for (let k = 0; k < raw.length; k++) {
      const p = raw[k], q = raw[(k + raw.length - 1) % raw.length];
      if (raw.length < 2 || p[0] !== q[0] || p[1] !== q[1]) { r.push(p); ids.push(marks[ri][k]); }
    }
    // (A vertex the loop turns back at: its chords in and out within about 8° of opposite.)
    if (r.length >= 3) for (let k = 0; k < r.length; k++) {
      if (ids[k] === null) continue;
      const p = r[(k + r.length - 1) % r.length], at = r[k], q = r[(k + 1) % r.length], hin = dist2d(p, at), hout = dist2d(at, q);
      if ((at[0] - p[0]) * (q[0] - at[0]) + (at[1] - p[1]) * (q[1] - at[1]) < -0.99 * hin * hout) {
        const mult = r.length >= 256 ? 16 : 4;
        cusps.push({ ring: ri, k, n: r.length, at, reach: mult * Math.max(hin, hout) });
      }
    }
    for (let k = 0; k < r.length; k++) {
      const a = r[k], b = r[(k + 1) % r.length], va = ids[k], vb = ids[(k + 1) % r.length];
      segs.push({ a, b, va, vb, ring: ri, k, n: r.length, lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) });
      if (va !== null) { const l = passes.get(va), pass = { prev: r[(k + r.length - 1) % r.length], at: a, next: b }; if (l) l.push(pass); else passes.set(va, [pass]); }
    }
  });
  segs.sort((x, y) => x.lo - y.lo);
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length && segs[j].lo <= segs[i].hi; j++) {
    const s = segs[i], t = segs[j];
    if (s.ring === t.ring && (Math.abs(s.k - t.k) <= 1 || Math.abs(s.k - t.k) === s.n - 1)) continue;
    if (meet(s.a, s.b, t.a, t.b) && !pinch(s, t, passes) && !cuspShape(s, t, cusps)) return `ring ${s.ring} segment ${s.k} and ring ${t.ring} segment ${t.k}`;
  }
  return null;
}
interface Seg { a: XY; b: XY; va: string | null; vb: string | null; ring: number; k: number; n: number; lo: number; hi: number }
interface Cusp { ring: number; k: number; n: number; at: XY; reach: number }
/** Whether segments s and t lie on either side of one of the cusps, both within its reach (see ringsCross). */
function cuspShape(s: Seg, t: Seg, cusps: readonly Cusp[]): boolean {
  for (const c of cusps) {
    if (c.ring !== s.ring || c.ring !== t.ring) continue;
    if (Math.max(dist2d(s.a, c.at), dist2d(s.b, c.at), dist2d(t.a, c.at), dist2d(t.b, c.at)) > c.reach) continue;
    // (Segment k runs from point k: those after the cusp, within half the ring of it, start at or past it.)
    const after = (x: Seg) => (x.k - c.k + c.n) % c.n < c.n / 2;
    if (after(s) !== after(t)) return true;
  }
  return false;
}
/** Whether segments s and t meet only at an end both have at one B-rep vertex, passed twice without crossing there. */
function pinch(s: Seg, t: Seg, passes: ReadonlyMap<string, readonly { prev: XY; at: XY; next: XY }[]>): boolean {
  const v = s.va !== null && (s.va === t.va || s.va === t.vb) ? s.va : s.vb !== null && (s.vb === t.va || s.vb === t.vb) ? s.vb : null;
  const at = v === null ? undefined : passes.get(v);
  if (!at || at.length !== 2) return false;
  // (Running along each other from the vertex: they share more than it.)
  const [sp, sq] = s.va === v ? [s.a, s.b] : [s.b, s.a], [tp, tq] = t.va === v ? [t.a, t.b] : [t.b, t.a];
  const dsx = sq[0] - sp[0], dsy = sq[1] - sp[1], dtx = tq[0] - tp[0], dty = tq[1] - tp[1], ls = Math.hypot(dsx, dsy), lt = Math.hypot(dtx, dty);
  if (Math.abs(dsx * dty - dsy * dtx) <= 1e-9 * ls * lt && dsx * dtx + dsy * dty > 0) return false;
  // (The two passes cross at the vertex when their rays alternate about it.)
  const rays = [{ a: rayAngle(at[0].at, at[0].prev), k: 0 }, { a: rayAngle(at[0].at, at[0].next), k: 0 }, { a: rayAngle(at[1].at, at[1].prev), k: 1 }, { a: rayAngle(at[1].at, at[1].next), k: 1 }].sort((x, y) => x.a - y.a);
  return !(rays[0].k !== rays[1].k && rays[1].k !== rays[2].k && rays[2].k !== rays[3].k);
}
const rayAngle = (from: XY, to: XY) => Math.atan2(to[1] - from[1], to[0] - from[0]);
/** Whether segments ab and cd have a point in common (within a relative 1e-9 of their lengths). */
function meet(a: XY, b: XY, c: XY, d: XY): boolean {
  const o = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const L = Math.max(dist2d(a, b), dist2d(c, d)), eps = 1e-9 * L * L;
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return true;
  // Touching: an end of one on the other.
  const on = (p: XY, q: XY, r: XY, orient: number) => Math.abs(orient) <= eps && r[0] >= Math.min(p[0], q[0]) - 1e-9 * L && r[0] <= Math.max(p[0], q[0]) + 1e-9 * L && r[1] >= Math.min(p[1], q[1]) - 1e-9 * L && r[1] <= Math.max(p[1], q[1]) + 1e-9 * L;
  return on(a, b, c, o1) || on(a, b, d, o2) || on(c, d, a, o3) || on(c, d, b, o4);
}
const polygonArea = (r: readonly XY[]) => { let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
const dist2 = (a: readonly number[], b: readonly number[]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const dist2d = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
