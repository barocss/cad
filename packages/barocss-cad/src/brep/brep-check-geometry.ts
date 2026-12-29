// The strict geometric checks of checkBrep (L0 validation, RB2), beyond topology: every edge lies on the
// surfaces of the faces using it, no loop crosses itself or another loop of its face (in the face's
// parameters), no face is a sliver (narrower than its tolerance allows), and no tolerance has grown past a cap
// of the model's size. Kept out of the builders' own checks (assertValidBrep): they cost point inversions.
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import type { Brep, BrepCoedge, BrepFace, BrepVertex } from './brep-core.js';
import type { Curve, FacetPatch, Point, Surface, XY } from '../types.js';
import { add, cross, dist, dot, sub, unit, dotSub, dist2, clamp, len, triCross, lerp, unitCross, div3, lenSq, clone3 } from '../core/vec3.js';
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
import { checkClosedSolidPinchAndCurvedSelfTouch } from './brep-check-pinch.js';
import { indexById, appendToMapArray, isFiniteNum } from '../core/kernel-ssot-utils.js';

import {
  isLineCurve,
  brepEdgeMaps,
  cachedBrepEntityMaps,
  coedgeStartVertex,
  getPreindexedBrepTopology,
  isNurbsFace,
  isForward,
  type BooleanCertifiedFrozenScope,
} from './brep-types-internal.js';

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
export interface Maps { loops: Map<string, Brep['loops'][number]>; coedges: Map<string, Brep['coedges'][number]>; edges: Map<string, Brep['edges'][number]> }
interface StrictCacheContext {
  readonly vertices: ReadonlyMap<string, BrepVertex>;
  readonly issueCount: () => number;
  readonly getSurfaceHash: (s: Surface | FacetPatch) => string;
  readonly getCurveHash: (c: Curve) => string;
}

function appendCoedgeByEdge(map: Map<string, BrepCoedge[]>, edgeId: string, coedge: BrepCoedge): void {
  appendToMapArray(map, edgeId, coedge);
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
export function planeMapper(face: BrepFace): Mapper | null {
  const S = face.surface as Surface;
  if (S.degreeU !== 1 || S.degreeV !== 1 || S.controlPoints.length !== 2 || S.controlPoints[0].length !== 2) return null;
  const [[p00, p01], [p10]] = S.controlPoints, u = sub(p10, p00), v = sub(p01, p00), n = cross(u, v), l = len(n);
  if (!(l > 0) || Math.hypot(...sub(S.controlPoints[1][1], add(p10, v))) > 1e-9 * Math.max(1, Math.hypot(...u), Math.hypot(...v))) return null;
  const nn: Point = div3(n, l), e1 = unit(u), e2 = cross(nn, e1);
  return { uv: p => { const d = sub(p, p00); return [dot(d, e1), dot(d, e2)]; }, gap: p => Math.abs(dotSub(p, p00, nn)), closed: false, planar: true, ku: 1, kv: 1 };
}

const _lmQ = new Float64Array(3);
const _lmQa = new Float64Array(3);
const _lmQb = new Float64Array(3);
const _lmNq = new Float64Array(3);
const _gapQ = new Float64Array(3);

/** Any other patch: Newton from the nearest of a 16 × 16 grid; closed when its sides meet (a seam) or collapse (a pole). */
export function surfaceMapper(face: BrepFace): Mapper {
  const S = face.surface as Surface, atInto = surfaceEvaluatorInto(S), { u: U, v: V } = surfaceDomain(S), N = 16;
  const grid: { a: number; b: number; p: Point }[] = new Array((N + 1) * (N + 1));
  let gi = 0;
  for (let i = 0; i <= N; i++) {
    const a = U[0] + (U[1] - U[0]) * i / N;
    for (let j = 0; j <= N; j++) {
      const b = V[0] + (V[1] - V[0]) * j / N;
      atInto(a, b, _gapQ);
      grid[gi++] = { a, b, p: clone3(_gapQ) };
    }
  }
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
  const activeSeeds = seeds.length ? seeds : grid;
  const stopTol = 1e-13 * size;
  return {
    uv: (p, hint) => nearestUV(atInto, U, V, activeSeeds, p, hint, stopTol),
    gap: (p, q) => {
      atInto(q[0], q[1], _gapQ);
      return dist(_gapQ, p);
    },
    closed,
    planar: false,
    ku: 1 / Math.max(1e-300, U[1] - U[0]),
    kv: 1 / Math.max(1e-300, V[1] - V[0]),
  };
}
/**
 * The parameters of the surface point nearest p: damped Newton (Levenberg–Marquardt, finite differences) from
 * the four nearest grid points and from `hint` (the previous sample's parameters along an edge), keeping the
 * best; a step is taken only when it brings the point nearer, so a pole (where the derivatives vanish) cannot
 * throw it off.
 */
function nearestUV(
  atInto: (u: number, v: number, out: Float64Array) => void,
  U: readonly number[],
  V: readonly number[],
  grid: readonly { a: number; b: number; p: Point }[],
  p: Point,
  hint: XY | null,
  stopTol: number,
): XY {
  let i0 = -1, i1 = -1, i2 = -1, i3 = -1;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity, d3 = Infinity;
  const px = p[0], py = p[1], pz = p[2];
  for (let i = 0; i < grid.length; i++) {
    const gp = grid[i].p;
    const dx = gp[0] - px, dy = gp[1] - py, dz = gp[2] - pz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d >= d3) continue;
    if (d < d0) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d0; i1 = i0; d0 = d; i0 = i; }
    else if (d < d1) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d; i1 = i; }
    else if (d < d2) { d3 = d2; i3 = i2; d2 = d; i2 = i; }
    else { d3 = d; i3 = i; }
  }
  let best: XY = [grid[i0].a, grid[i0].b], bd = Math.sqrt(d0);
  if (hint) {
    const q = descend(atInto, U, V, hint[0], hint[1], p);
    atInto(q[0], q[1], _gapQ);
    const d = Math.hypot(_gapQ[0] - px, _gapQ[1] - py, _gapQ[2] - pz);
    if (d < bd) { bd = d; best = q; }
    if (bd <= stopTol) return best;
  }
  const nearIdx = [i0, i1, i2, i3];
  for (let k = 0; k < 4; k++) {
    const idx = nearIdx[k];
    if (idx < 0) break;
    const g = grid[idx];
    const q = descend(atInto, U, V, g.a, g.b, p);
    atInto(q[0], q[1], _gapQ);
    const d = Math.hypot(_gapQ[0] - px, _gapQ[1] - py, _gapQ[2] - pz);
    if (d < bd) { bd = d; best = q; }
    if (bd <= stopTol) break;
  }
  return best;
}
/** Levenberg–Marquardt on |S(a, b) − p|² from (a, b), within the domain. */
function descend(
  atInto: (u: number, v: number, out: Float64Array) => void,
  U: readonly number[],
  V: readonly number[],
  a: number,
  b: number,
  p: Point,
): XY {
  const px = p[0], py = p[1], pz = p[2];
  const u0 = U[0], u1 = U[1], v0 = V[0], v1 = V[1];
  const spanU = u1 - u0, spanV = v1 - v0;
  const ha = 1e-7 * spanU, hb = 1e-7 * spanV;
  atInto(a, b, _lmQ);
  let qx = _lmQ[0], qy = _lmQ[1], qz = _lmQ[2];
  let f = (qx - px) * (qx - px) + (qy - py) * (qy - py) + (qz - pz) * (qz - pz);
  let lambda = 1e-6;
  for (let it = 0; it < 60 && f > 0; it++) {
    const ia = a + ha <= u1 ? ha : -ha, ib = b + hb <= v1 ? hb : -hb;
    const invIa = 1 / ia, invIb = 1 / ib;
    atInto(a + ia, b, _lmQa);
    atInto(a, b + ib, _lmQb);
    const sux = (_lmQa[0] - qx) * invIa, suy = (_lmQa[1] - qy) * invIa, suz = (_lmQa[2] - qz) * invIa;
    const svx = (_lmQb[0] - qx) * invIb, svy = (_lmQb[1] - qy) * invIb, svz = (_lmQb[2] - qz) * invIb;
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const g11 = sux * sux + suy * suy + suz * suz;
    const g12 = sux * svx + suy * svy + suz * svz;
    const g22 = svx * svx + svy * svy + svz * svz;
    const r1 = rx * sux + ry * suy + rz * suz;
    const r2 = rx * svx + ry * svy + rz * svz;
    const sc = g11 + g22 || 1;
    let moved = false;
    for (let tries = 0; tries < 12 && !moved; tries++) {
      const d11 = g11 + lambda * sc, d22 = g22 + lambda * sc, det = d11 * d22 - g12 * g12;
      if (!(Math.abs(det) > 1e-300)) { lambda *= 10; continue; }
      const na = Math.min(u1, Math.max(u0, a + (r1 * d22 - r2 * g12) / det));
      const nb = Math.min(v1, Math.max(v0, b + (d11 * r2 - g12 * r1) / det));
      atInto(na, nb, _lmNq);
      const nqx = _lmNq[0], nqy = _lmNq[1], nqz = _lmNq[2];
      const nf = (nqx - px) * (nqx - px) + (nqy - py) * (nqy - py) + (nqz - pz) * (nqz - pz);
      if (nf < f) {
        const step = Math.max(Math.abs(na - a) / spanU, Math.abs(nb - b) / spanV);
        a = na; b = nb; qx = nqx; qy = nqy; qz = nqz; f = nf; lambda = Math.max(1e-12, lambda / 10);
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
  const { loops, coedges, edges } = brepEdgeMaps(brep);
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
        const count = isLineCurve(edge.curve) ? SAMPLES_LINE : SAMPLES_CURVE;
        const stations = rationalEdgeStations(edge.curve, count);
        const samples = stations?.length ?? count;
        let last: Point | undefined;
        for (let k = 0; k < samples; k++) {
          const f = k / (count - 1);
          const t = isForward(c) ? stations?.[k] ?? a + (b - a) * f : stations?.[samples - 1 - k] ?? b - (b - a) * f;
          const p = at(t);
          if (last) perimeter += dist(last, p);
          if (k < samples - 1) ring.push(mapper.uv(p, null));
          last = p;
        }
      }
      rings.push(ring);
    }
    let width = planarWidth(rings, perimeter);
    if (perimeter > 0 && width < tolerance) {
      const maps = { loops, coedges, edges };
      for (const mult of [8, 64]) {
        const [fineRings] = sampledRings(face, maps as Maps, mapper, mult * (SAMPLES_CURVE - 1) + 1);
        width = planarWidth(fineRings, perimeter);
        if (width >= tolerance) break;
      }
      if (width < tolerance) return `face ${face.id} is a sliver (width ${width.toExponential(2)} mm)`;
    }
  }
  return undefined;
}

function forEachFaceEdge(f: BrepFace, maps: Maps, fn: (e: Brep['edges'][number]) => void): void {
  for (let li = 0; li < f.loops.length; li++) {
    const lp = maps.loops.get(f.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (e) fn(e);
    }
  }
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
        const start = coedgeStartVertex(c, e);
        const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve), line = isLineCurve(e.curve), n = line ? SAMPLES_LINE : SAMPLES_CURVE;
        const stations = mapper.planar ? rationalEdgeStations(e.curve, n) : undefined;
        const samples = stations?.length ?? n;
        // Edges stay within their own tolerance of the surface, or 1e-6 of the model where that is larger
        // (traced intersections are fitted to that).
        const limit = Math.max(10 * e.tolerance, 1e-6 * sizeScale);
        let last: Point | null = null, hint: XY | null = null;
        for (let k = 0; k < samples; k++) {
          const f = k / (n - 1);
          const t = isForward(c)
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
      // Refine curved edge chords before reporting a sliver on thin annular faces (e.g. cut knurl recess rings, #5997).
      if (mapper.planar && perimeter > 0) {
        facePlanarWidth = planarWidth(rings, perimeter);
        if (facePlanarWidth < faceTol) {
          for (const mult of [8, 64]) {
            const [fineRings] = sampledRings(face, maps, mapper, mult * (SAMPLES_CURVE - 1) + 1);
            facePlanarWidth = planarWidth(fineRings, perimeter);
            if (facePlanarWidth >= faceTol) break;
          }
        }
        if (facePlanarWidth < faceTol) add('geometry', `face ${face.id} is a sliver (width ${facePlanarWidth.toExponential(2)} mm)`);
      }
    }
    if (ctx && fKey !== undefined && ctx.issueCount() === issuesBefore && issuesBefore < 32) {
      setCachedStrictFace(fKey, faceMaxGap, facePlanarWidth);
    }
  }
  checkCoincidentShellVertices(brep, maps, add, ctx?.vertices);
  checkClosedShellEdgeOnFaceSelfTouch(brep, maps, add);
  checkClosedSolidPinchAndCurvedSelfTouch({ normalAt, planeMapper, segmentDistance, surfaceMapper }, brep, maps, add, ctx?.vertices);
  return { maximumEdgeSurfaceGapMM };
}

/**
 * Rejects closed shells where an edge's interior lies strictly inside a non-incident planar face of
 * the same shell (e.g. mirroring a drafted/chamfered body across its neutral plane merges the two
 * coplanar bottom faces while the two drafted walls pinch along a 1D interior edge, #4493).
 */
const _edgeOnFaceMidPt: Point = [0, 0, 0];

function checkClosedShellEdgeOnFaceSelfTouch(
  brep: Brep,
  maps: Maps,
  add: (kind: string, detail: string) => void,
  frozenScope?: BooleanCertifiedFrozenScope,
): void {
  const cm = cachedBrepEntityMaps(brep);
  const singleShell = brep.shells.length === 1;
  const preRaw = singleShell ? getPreindexedBrepTopology(brep) : undefined;
  const pre = preRaw?.allBackpointersAndLoopsValid && brep.shells[0].faces.length === brep.faces.length ? preRaw : undefined;

  for (let si = 0; si < brep.shells.length; si++) {
    const sh = brep.shells[si];
    if (!sh.closed) continue;

    type PlanarFaceInfo = {
      readonly face: BrepFace;
      readonly faceId: string;
      readonly faceIndex: number;
      readonly hasCurvedTrim: boolean;
      readonly origin: Point;
      readonly normal: Point;
      readonly uAxis: Point;
      readonly vAxis: Point;
      readonly tol: number;
      readonly minX: number; readonly minY: number; readonly minZ: number;
      readonly maxX: number; readonly maxY: number; readonly maxZ: number;
      readonly frozenOrigin: 0 | 1 | -1;
      edgeIds: Set<string> | null;
      edgeMask: Uint8Array | null;
      outer: XY[] | null;
      inners: XY[][] | null;
      innerBoxes: Float64Array | null;
    };

    const planarFaces: PlanarFaceInfo[] = [];
    const shellEdgesMap = singleShell ? null : new Map<string, Brep['edges'][number]>();

    for (let fi = 0; fi < sh.faces.length; fi++) {
      const f = pre ? brep.faces[fi] : cm.faces.get(sh.faces[fi]);
      if (!f) continue;
      if (shellEdgesMap !== null) {
        forEachFaceEdge(f, maps, e => { if (!shellEdgesMap.has(e.id)) shellEdgesMap.set(e.id, e); });
      }
      if (!isNurbsFace(f)) continue;
      const s = f.surface;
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
        const nVec = triCross(p00, p10, p01);
        const nLen = len(nVec);
        if (nLen > 1e-12) {
          const candN: Point = div3(nVec, nLen);
          let flat = true;
          const flatTol = Math.max(1e-6, fTol);
          outerFlat: for (let r = 0; r < s.controlPoints.length; r++) {
            for (let c = 0; c < s.controlPoints[r].length; c++) {
              if (Math.abs(dotSub(s.controlPoints[r][c], p00, candN)) > flatTol) {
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
      const uAxis = unitCross(normal, ref);
      const vAxis = unitCross(normal, uAxis);

      let maxFaceEdgeTol = 0;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let hasCurvedTrim = false;
      let hasOuterLoop = false;

      if (pre) {
        const ls = pre.fLoopStart[fi], ll = pre.fLoopLen[fi];
        const uniformTol =
          !pre.hasTolGrowthOrInvalidTol &&
          brep.edges.length > 0 &&
          brep.vertices.length > 0 &&
          brep.edges[0].tolerance === brep.vertices[0].tolerance
            ? brep.edges[0].tolerance
            : 0;
        if (uniformTol > 0) maxFaceEdgeTol = uniformTol;
        for (let k = 0; k < ll; k++) {
          const lIdx = ls + k;
          const isOuter = brep.loops[lIdx].kind === 'outer';
          if (isOuter) hasOuterLoop = true;
          else if (uniformTol > 0 && hasCurvedTrim) continue;
          const cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
          for (let ci = 0; ci < cl; ci++) {
            const e = brep.edges[pre.cEdgeIdx[cs + ci]];
            if (uniformTol === 0 && isFiniteNum(e.tolerance) && e.tolerance > maxFaceEdgeTol) {
              maxFaceEdgeTol = e.tolerance;
            }
            const c = e.curve;
            if (!(c.degree <= 1 && c.controlPoints.length <= 2)) {
              hasCurvedTrim = true;
              if (!isOuter && uniformTol > 0) break;
            }
            if (isOuter) {
              for (let cpi = 0; cpi < c.controlPoints.length; cpi++) {
                const cp = c.controlPoints[cpi];
                if (cp[0] < minX) minX = cp[0]; if (cp[0] > maxX) maxX = cp[0];
                if (cp[1] < minY) minY = cp[1]; if (cp[1] > maxY) maxY = cp[1];
                if (cp[2] < minZ) minZ = cp[2]; if (cp[2] > maxZ) maxZ = cp[2];
              }
            }
          }
        }
      } else {
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp) continue;
          const isOuter = lp.kind === 'outer';
          if (isOuter) hasOuterLoop = true;
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            const e = ce ? maps.edges.get(ce.edge) : undefined;
            if (!e) continue;
            if (isFiniteNum(e.tolerance) && e.tolerance > maxFaceEdgeTol) {
              maxFaceEdgeTol = e.tolerance;
            }
            const c = e.curve;
            if (!(c.degree <= 1 && c.controlPoints.length <= 2)) hasCurvedTrim = true;
            if (isOuter) {
              for (let cpi = 0; cpi < c.controlPoints.length; cpi++) {
                const cp = c.controlPoints[cpi];
                if (cp[0] < minX) minX = cp[0]; if (cp[0] > maxX) maxX = cp[0];
                if (cp[1] < minY) minY = cp[1]; if (cp[1] > maxY) maxY = cp[1];
                if (cp[2] < minZ) minZ = cp[2]; if (cp[2] > maxZ) maxZ = cp[2];
              }
            }
          }
        }
      }
      if (hasOuterLoop && minX <= maxX) {
        const globalFi = pre ? fi : (singleShell && sh.faces[fi] === f.id ? fi : (cm.faceIdx.get(f.id) ?? -1));
        const originArr = frozenScope?.subsetFaceOrigin ?? frozenScope?.frozenFaceOrigin;
        const frozenOrigin: 0 | 1 | -1 = originArr && globalFi >= 0
          ? (originArr[globalFi] as 0 | 1 | -1)
          : -1;
        planarFaces.push({
          face: f, faceId: f.id, faceIndex: globalFi, hasCurvedTrim, origin, normal, uAxis, vAxis,
          tol: maxFaceEdgeTol > 0 ? maxFaceEdgeTol : 1e-6,
          minX, minY, minZ, maxX, maxY, maxZ, frozenOrigin,
          edgeIds: null, edgeMask: null,
          outer: null, inners: null, innerBoxes: null,
        });
      }
    }

    if (!planarFaces.length) continue;

    const faceOwnsEdge = (pf: PlanarFaceInfo, e: Brep['edges'][number], globalEi: number): boolean => {
      if (pre && pf.faceIndex >= 0 && globalEi >= 0) {
        let mask = pf.edgeMask;
        if (mask === null) {
          mask = new Uint8Array(brep.edges.length);
          const ls = pre.fLoopStart[pf.faceIndex], ll = pre.fLoopLen[pf.faceIndex];
          for (let k = 0; k < ll; k++) {
            const lIdx = ls + k, cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
            for (let ci = 0; ci < cl; ci++) mask[pre.cEdgeIdx[cs + ci]] = 1;
          }
          pf.edgeMask = mask;
        }
        return mask[globalEi] === 1;
      }
      let set = pf.edgeIds;
      if (set === null) {
        set = new Set<string>();
        forEachFaceEdge(pf.face, maps, e => { set!.add(e.id); });
        pf.edgeIds = set;
      }
      return set.has(e.id);
    };

    const ensureFaceLoops = (pf: PlanarFaceInfo): { outer: XY[]; inners: XY[][]; innerBoxes: Float64Array } => {
      if (pf.outer !== null && pf.inners !== null && pf.innerBoxes !== null) {
        return { outer: pf.outer, inners: pf.inners, innerBoxes: pf.innerBoxes };
      }
      let outer: XY[] = [];
      const inners: XY[][] = [];
      const { face: f, origin, uAxis, vAxis } = pf;
      for (let li = 0; li < f.loops.length; li++) {
        const lp = maps.loops.get(f.loops[li]);
        if (!lp) continue;
        const poly: XY[] = [];
        for (let ci = 0; ci < lp.coedges.length; ci++) {
          const ce = maps.coedges.get(lp.coedges[ci]);
          const e = ce ? maps.edges.get(ce.edge) : undefined;
          if (!e) continue;
          const c = e.curve;
          const isLine = c.degree <= 1 && c.controlPoints.length <= 2;
          const steps = isLine ? 1 : 32;
          let fallbackEv: ((t: number) => Point) | undefined;
          let t0 = 0, t1 = 1;
          if (!canEvalClampedFast(c)) {
            [t0, t1] = curveDomain(c);
            fallbackEv = curveEvaluator(c);
          }
          const forward = ce!.sense === 'forward';
          for (let k = 0; k < steps; k++) {
            const frac = forward ? k / steps : 1 - k / steps;
            const pt = fallbackEv ? fallbackEv(t0 + (t1 - t0) * frac) : evalClampedFast(c, frac);
            const dx = pt[0] - origin[0], dy = pt[1] - origin[1], dz = pt[2] - origin[2];
            poly.push([
              dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2],
              dx * vAxis[0] + dy * vAxis[1] + dz * vAxis[2],
            ]);
          }
        }
        if (poly.length >= 3) {
          if (lp.kind === 'outer') outer = poly;
          else inners.push(poly);
        }
      }
      const innerBoxes = new Float64Array(inners.length * 4);
      for (let hi = 0; hi < inners.length; hi++) {
        const hp = inners[hi];
        let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
        for (let pi = 0; pi < hp.length; pi++) {
          const u = hp[pi][0], v = hp[pi][1];
          if (u < u0) u0 = u; if (u > u1) u1 = u;
          if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
        const off = hi * 4;
        innerBoxes[off] = u0; innerBoxes[off + 1] = v0; innerBoxes[off + 2] = u1; innerBoxes[off + 3] = v1;
      }
      pf.outer = outer;
      pf.inners = inners;
      pf.innerBoxes = innerBoxes;
      return { outer, inners, innerBoxes };
    };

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
        const t = l2 > 1e-24 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
        const ex = px - (ax + dx * t), ey = py - (ay + dy * t);
        const d2 = ex * ex + ey * ey;
        if (d2 < best) best = d2;
      }
      return best;
    };

    const refineCurvedFaceLoopsNear = (pf: PlanarFaceInfo, pu: number, pv: number, bndTol: number): { outer: XY[]; inners: XY[][] } => {
      let fineOuter: XY[] = [];
      const fineInners: XY[][] = [];
      const { face: f, origin, uAxis, vAxis } = pf;
      const toUV = (pt: Point): XY => {
        const dx = pt[0] - origin[0], dy = pt[1] - origin[1], dz = pt[2] - origin[2];
        return [
          dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2],
          dx * vAxis[0] + dy * vAxis[1] + dz * vAxis[2],
        ];
      };
      for (let li = 0; li < f.loops.length; li++) {
        const lp = maps.loops.get(f.loops[li]);
        if (!lp) continue;
        const poly: XY[] = [];
        for (let ci = 0; ci < lp.coedges.length; ci++) {
          const ce = maps.coedges.get(lp.coedges[ci]);
          const e = ce ? maps.edges.get(ce.edge) : undefined;
          if (!e) continue;
          const c = e.curve;
          const forward = ce!.sense === 'forward';
          let fallbackEv: ((t: number) => Point) | undefined;
          let t0 = 0, t1 = 1;
          if (!canEvalClampedFast(c)) {
            [t0, t1] = curveDomain(c);
            fallbackEv = curveEvaluator(c);
          }
          const evalFrac = (frac: number): XY => {
            const s = forward ? frac : 1 - frac;
            return toUV(fallbackEv ? fallbackEv(t0 + (t1 - t0) * s) : evalClampedFast(c, s));
          };
          if (c.degree <= 1 && c.controlPoints.length <= 2) {
            poly.push(evalFrac(0));
            continue;
          }
          const coarseSteps = 64;
          const coarsePts: XY[] = new Array(coarseSteps + 1);
          for (let k = 0; k <= coarseSteps; k++) coarsePts[k] = evalFrac(k / coarseSteps);
          for (let k = 0; k < coarseSteps; k++) {
            const a = coarsePts[k], b = coarsePts[k + 1];
            poly.push(a);
            const dx = b[0] - a[0], dy = b[1] - a[1];
            const l2 = dx * dx + dy * dy;
            const chord = Math.sqrt(l2);
            const tProj = l2 > 1e-24 ? clamp(((pu - a[0]) * dx + (pv - a[1]) * dy) / l2, 0, 1) : 0;
            const distToChord = Math.hypot(pu - (a[0] + dx * tProj), pv - (a[1] + dy * tProj));
            if (distToChord <= chord + bndTol * 4) {
              const subSteps = 64;
              for (let sk = 1; sk < subSteps; sk++) {
                poly.push(evalFrac((k + sk / subSteps) / coarseSteps));
              }
            }
          }
        }
        if (poly.length >= 3) {
          if (lp.kind === 'outer') fineOuter = poly;
          else fineInners.push(poly);
        }
      }
      return { outer: fineOuter.length >= 3 ? fineOuter : ensureFaceLoops(pf).outer, inners: fineInners };
    };

    const edgeList = singleShell ? brep.edges : Array.from(shellEdgesMap!.values());
    for (let ei = 0; ei < edgeList.length; ei++) {
      const e = edgeList[ei];
      const globalEi = singleShell ? ei : (cm.edgeIdx.get(e.id) ?? -1);
      const edgeOrigin: 0 | 1 | -1 = frozenScope && globalEi >= 0
        ? (frozenScope.preservedEdgeOrigin[globalEi] as 0 | 1 | -1)
        : -1;
      let midReady = false;
      const mid = _edgeOnFaceMidPt;
      for (let fi = 0; fi < planarFaces.length; fi++) {
        const pf = planarFaces[fi];
        if (edgeOrigin >= 0 && edgeOrigin === pf.frozenOrigin) continue;
        if (!midReady) {
          evalEdgeMidpointInto(e.curve, mid);
          midReady = true;
        }
        const eTolRaw = isFiniteNum(e.tolerance) ? e.tolerance : 1e-6;
        const eTol = Math.max(pf.tol, eTolRaw, 1e-10);
        if (
          mid[0] < pf.minX - eTol || mid[0] > pf.maxX + eTol ||
          mid[1] < pf.minY - eTol || mid[1] > pf.maxY + eTol ||
          mid[2] < pf.minZ - eTol || mid[2] > pf.maxZ + eTol
        ) continue;
        const dVec = sub(mid, pf.origin);
        if (Math.abs(dot(dVec, pf.normal)) > eTol) continue;
        if (faceOwnsEdge(pf, e, globalEi)) continue;
        const mu = dot(dVec, pf.uAxis), mv = dot(dVec, pf.vAxis);
        const bndTol = Math.max(eTol * 2, 1e-4);
        const bndTolSq = bndTol * bndTol;
        if (pf.hasCurvedTrim) {
          const fine = refineCurvedFaceLoopsNear(pf, mu, mv, bndTol);
          if (minDistSqToPoly2D(mu, mv, fine.outer) <= bndTolSq) continue;
          if (!pointInPoly2D(mu, mv, fine.outer)) continue;
          let inFineHole = false;
          for (let hi = 0; hi < fine.inners.length; hi++) {
            if (minDistSqToPoly2D(mu, mv, fine.inners[hi]) <= bndTolSq || pointInPoly2D(mu, mv, fine.inners[hi])) {
              inFineHole = true;
              break;
            }
          }
          if (!inFineHole) {
            add('geometry', `shell ${sh.id} self-touches: edge ${e.id} lies on interior of face ${pf.faceId}`);
            return;
          }
          continue;
        }
        const loops2d = ensureFaceLoops(pf);
        if (loops2d.outer.length < 3) continue;
        if (minDistSqToPoly2D(mu, mv, loops2d.outer) <= bndTolSq) continue;
        if (!pointInPoly2D(mu, mv, loops2d.outer)) continue;
        let inHole = false;
        const ib = loops2d.innerBoxes;
        for (let hi = 0; hi < loops2d.inners.length; hi++) {
          const off = hi * 4;
          if (mu < ib[off] - bndTol || mu > ib[off + 2] + bndTol || mv < ib[off + 1] - bndTol || mv > ib[off + 3] + bndTol) continue;
          if (minDistSqToPoly2D(mu, mv, loops2d.inners[hi]) <= bndTolSq || pointInPoly2D(mu, mv, loops2d.inners[hi])) {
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
      forEachFaceEdge(f, maps, e => {
        if (seenE.has(e.id)) return;
        seenE.add(e.id);
        shellEdges.push(e);
        for (let vi = 0; vi < 2; vi++) {
          const vid = e.vertices[vi];
          if (seenV.has(vid)) continue;
          seenV.add(vid);
          const v = vertices.get(vid);
          if (v) shellVerts.push(v);
        }
      });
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

function canEvalClampedFast(c: Curve): boolean {
  if (c.kind !== 'curve') return false;
  if (isLineCurve(c) && c.weights.length === 2 && c.knots.length === 4
    && c.weights[0] === 1 && c.weights[1] === 1 && c.knots[0] === c.knots[1] && c.knots[2] === c.knots[3] && c.knots[1] < c.knots[2]) {
    return true;
  }
  if (c.degree === 2 && c.controlPoints.length === 3 && c.weights.length === 3 && c.knots.length === 6
    && c.weights[0] === 1 && c.weights[2] === 1 && c.weights[1] > 0
    && c.knots[0] === c.knots[2] && c.knots[3] === c.knots[5] && c.knots[2] < c.knots[3]) {
    return true;
  }
  return c.degree === 2 && c.controlPoints.length === 5 && c.weights.length === 5 && c.knots.length === 8
    && c.weights[0] === 1 && c.weights[2] === 1 && c.weights[4] === 1 && c.weights[1] > 0 && c.weights[3] > 0
    && c.knots[0] === c.knots[1] && c.knots[1] === c.knots[2]
    && c.knots[3] === c.knots[4]
    && c.knots[5] === c.knots[6] && c.knots[6] === c.knots[7]
    && c.knots[2] < c.knots[3] && c.knots[4] < c.knots[5];
}

function evalQuadBezierSpan(p0: Point, p1: Point, p2: Point, w1: number, s: number): Point {
  if (s <= 0) return p0;
  if (s >= 1) return p2;
  const u = 1 - s;
  const b0 = u * u, b1 = 2 * u * s * w1, b2 = s * s;
  const invW = 1 / (b0 + b1 + b2);
  return [
    (b0 * p0[0] + b1 * p1[0] + b2 * p2[0]) * invW,
    (b0 * p0[1] + b1 * p1[1] + b2 * p2[1]) * invW,
    (b0 * p0[2] + b1 * p1[2] + b2 * p2[2]) * invW,
  ];
}

function evalClampedFast(c: Curve, frac: number): Point {
  const cp = c.controlPoints;
  if (c.degree === 1) {
    const p0 = cp[0], p1 = cp[1];
    if (frac <= 0) return p0;
    if (frac >= 1) return p1;
    return lerp(p0, p1, frac);
  }
  if (cp.length === 3) {
    return evalQuadBezierSpan(cp[0], cp[1], cp[2], c.weights[1], frac);
  }
  if (frac <= 0) return cp[0];
  if (frac >= 1) return cp[4];
  const k0 = c.knots[2], km = c.knots[3], k1 = c.knots[5];
  const t = k0 + (k1 - k0) * frac;
  if (t <= km) {
    return evalQuadBezierSpan(cp[0], cp[1], cp[2], c.weights[1], (t - k0) / (km - k0));
  }
  return evalQuadBezierSpan(cp[2], cp[3], cp[4], c.weights[3], (t - km) / (k1 - km));
}

function evalEdgeMidpointInto(c: Curve, out: Point): void {
  if (canEvalClampedFast(c)) {
    const cp = c.controlPoints;
    if (c.degree === 1) {
      const p0 = cp[0], p1 = cp[1];
      out[0] = 0.5 * (p0[0] + p1[0]);
      out[1] = 0.5 * (p0[1] + p1[1]);
      out[2] = 0.5 * (p0[2] + p1[2]);
      return;
    }
    if (cp.length === 3) {
      const p0 = cp[0], p1 = cp[1], p2 = cp[2];
      const b1 = 0.5 * c.weights[1];
      const invW = 1 / (0.5 + b1);
      out[0] = (0.25 * (p0[0] + p2[0]) + b1 * p1[0]) * invW;
      out[1] = (0.25 * (p0[1] + p2[1]) + b1 * p1[1]) * invW;
      out[2] = (0.25 * (p0[2] + p2[2]) + b1 * p1[2]) * invW;
      return;
    }
    const k0 = c.knots[2], km = c.knots[3], k1 = c.knots[5];
    const tMid = 0.5 * (k0 + k1);
    if (Math.abs(tMid - km) <= 1e-15 * (k1 - k0)) {
      const pm = cp[2];
      out[0] = pm[0]; out[1] = pm[1]; out[2] = pm[2];
      return;
    }
    const pt = evalClampedFast(c, 0.5);
    out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
    return;
  }
  const [t0, t1] = curveDomain(c);
  const pt = curveEvaluator(c)(0.5 * (t0 + t1));
  out[0] = pt[0]; out[1] = pt[1]; out[2] = pt[2];
}

/** Combined self-touch and pinch check for untouched analytic Boolean outputs, sharing topology index maps once. */
export function untouchedBooleanSelfTouchIssue(brep: Brep, frozenScope?: BooleanCertifiedFrozenScope): string | null {
  const vIssue = coincidentShellVertexIssue(brep, frozenScope);
  if (vIssue !== null) return vIssue;
  let hasClosedShell = false;
  for (let i = 0; i < brep.shells.length; i++) {
    if (brep.shells[i].closed) { hasClosedShell = true; break; }
  }
  let hasClosedSolid = false;
  for (let i = 0; i < brep.bodies.length; i++) {
    if (brep.bodies[i].kind === 'solid') { hasClosedSolid = true; break; }
  }
  const needEdgeOnFace = hasClosedShell && brep.faces.length >= 4;
  const needPinch = hasClosedSolid && brep.faces.length >= 2;
  if (!needEdgeOnFace && !needPinch) return null;
  // Pass `cm` directly as `Maps` so its lazy `.loops`/`.coedges`/`.edges`/`.vertices` getters are only
  // materialized if a non-preindexed fallback actually reads them (#5148).
  const cm = cachedBrepEntityMaps(brep);
  let issue: string | null = null;
  const capture = (_kind: string, detail: string) => { if (issue === null) issue = detail; };
  if (needEdgeOnFace) {
    checkClosedShellEdgeOnFaceSelfTouch(brep, cm, capture, frozenScope);
    if (issue !== null) return issue;
  }
  if (needPinch) {
    checkClosedSolidPinchAndCurvedSelfTouch(
      { normalAt, planeMapper, segmentDistance, surfaceMapper },
      brep,
      cm,
      capture,
      undefined,
      frozenScope,
    );
  }
  return issue;
}

export function closedSolidPinchOrSelfTouchIssue(brep: Brep): string | null {
  let hasClosedSolid = false;
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    if (brep.bodies[bi].kind === 'solid') { hasClosedSolid = true; break; }
  }
  if (!hasClosedSolid || brep.faces.length < 2) return null;
  const loops = indexById(brep.loops), coedges = indexById(brep.coedges), edges = indexById(brep.edges), vertices = indexById(brep.vertices);
  let issue: string | null = null;
  checkClosedSolidPinchAndCurvedSelfTouch(
    { normalAt, planeMapper, segmentDistance, surfaceMapper },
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
  const loops = indexById(brep.loops), coedges = indexById(brep.coedges), edges = indexById(brep.edges), vertices = indexById(brep.vertices);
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
export function coincidentShellVertexIssue(brep: Brep, frozenScope?: BooleanCertifiedFrozenScope): string | null {
  if (brep.shells.length === 1 && brep.shells[0].closed) {
    if (frozenScope?.distinctPointVerticesCertified) return null;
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
  const { loops, coedges, edges } = brepEdgeMaps(brep);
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
  _brep: Brep,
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
    return !!n1 && !!n2 && Math.acos(Math.min(1, Math.abs(dot(n1, n2)))) < 1e-4;
  });
  return seam ? { gap, chord } : null;
}
/** A face's unit normal (either way) at its point nearest x: a plane's, else by differences at its parameters there. */
export function normalAt(face: Brep['faces'][number], x: Point): Point | null {
  const S = face.surface as Surface, plane = planeMapper(face);
  if (plane) { const [[p00, p01], [p10]] = S.controlPoints, n = triCross(p00, p10, p01), l = len(n); return l > 0 ? div3(n, l) : null; }
  const q = surfaceMapper(face).uv(x, null), at = surfaceEvaluator(S), { u: U, v: V } = surfaceDomain(S), hu = 1e-6 * (U[1] - U[0]), hv = 1e-6 * (V[1] - V[0]);
  const ua = Math.min(U[1], q[0] + hu), ub = Math.max(U[0], q[0] - hu), va = Math.min(V[1], q[1] + hv), vb = Math.max(V[0], q[1] - hv);
  const du = sub(at(ua, q[1]), at(ub, q[1])), dv = sub(at(q[0], va), at(q[0], vb)), n = cross(du, dv), l = len(n);
  return l > 0 ? div3(n, l) : null;
}
export function segmentDistance(x: Point, a: Point, b: Point): number {
  const d = sub(b, a), l2 = lenSq(d);
  const t = l2 > 0 ? clamp(((x[0] - a[0]) * d[0] + (x[1] - a[1]) * d[1] + (x[2] - a[2]) * d[2]) / l2, 0, 1) : 0;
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
      const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve), n = isLineCurve(e.curve) ? SAMPLES_LINE : curveSamples;
      const stations = mapper.planar ? rationalEdgeStations(e.curve, n) : undefined;
      const samples = stations?.length ?? n;
      let hint: XY | null = null;
      for (let k = 0; k < samples - 1; k++) {
        const f = k / (n - 1);
        const t = isForward(c) ? stations?.[k] ?? t0 + (t1 - t0) * f : stations?.[samples - 1 - k] ?? t1 - (t1 - t0) * f;
        const q = mapper.uv(at(t), hint);
        hint = q; ring.push([q[0] * mapper.ku, q[1] * mapper.kv]); mark.push(k === 0 ? (coedgeStartVertex(c, e)) : null);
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
const dist2d = (a: XY, b: XY) => dist2(a, b);
