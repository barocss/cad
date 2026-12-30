// Shared edge-to-surface projection mappers, tolerance-cap, and facet-edge checks used by
// `strictGeometry` (brep-check-geometry.ts), STEP sewn-gap verification (step-internal.ts),
// and facet-only B-rep validation (facet-copy-internal.ts).
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import type { Brep, BrepFace } from './brep-types-internal.js';
import type { Point, Surface, XY } from '../types.js';
import { add, cross, dist, dot, sub, unit, dotSub, len, div3, clone3 } from '../core/vec3.js';
import { rationalEdgeStations } from './compressed-edge-stations.js';
import { isLineCurve, isForward } from './brep-types-internal.js';

export interface Maps {
  loops: Map<string, Brep['loops'][number]>;
  coedges: Map<string, Brep['coedges'][number]>;
  edges: Map<string, Brep['edges'][number]>;
}

/** Samples along an edge use (a line: its ends and middle; a curve: 9), in the coedge's direction. */
export const SAMPLES_LINE = 3;
export const SAMPLES_CURVE = 9;
/** A tolerance may grow to this share of the model's size (at least 1 mm across): past it, it has blown up (a sewing or fitting default is 1e-3 at most). */
export const TOLERANCE_CAP = 1e-3;

/** A face's way of mapping a point to its parameters and measuring how far off its surface the point is. */
export interface Mapper {
  uv(p: Point, hint: XY | null): XY;
  gap(p: Point, q: XY): number;
  closed: boolean;
  planar: boolean;
  ku: number;
  kv: number;
}

/** Every polyline edge vertex of a facet face is one of its patch's vertices (exactly). */
export function facetEdgesOnPatch(face: BrepFace, P: Float64Array, maps: Maps, addIssue: (kind: string, detail: string) => void): void {
  const have = new Set<string>();
  for (let i = 0; i < P.length; i += 3) have.add(`${P[i]},${P[i + 1]},${P[i + 2]}`);
  for (const lid of face.loops) for (const cid of maps.loops.get(lid)?.coedges ?? []) {
    const e = maps.edges.get(maps.coedges.get(cid)?.edge ?? ''); if (!e) continue;
    for (const p of e.curve.controlPoints) if (!have.has(`${p[0]},${p[1]},${p[2]}`)) { addIssue('geometry', `edge ${e.id} leaves the facets of face ${face.id}`); return; }
  }
}

/** A flat bilinear patch: parameters by projection, the gap as the distance from its plane. */
export function planeMapper(face: BrepFace): Mapper | null {
  const S = face.surface as Surface;
  if (S.degreeU !== 1 || S.degreeV !== 1 || S.controlPoints.length !== 2 || S.controlPoints[0].length !== 2) return null;
  const [[p00, p01], [p10]] = S.controlPoints, u = sub(p10, p00), v = sub(p01, p00), n = cross(u, v), l = len(n);
  if (!(l > 0) || Math.hypot(...sub(S.controlPoints[1][1], add(p10, v))) > 1e-9 * Math.max(1, Math.hypot(...u), Math.hypot(...v))) return null;
  const nn: Point = div3(n, l), e1 = unit(u), e2 = cross(nn, e1);
  return { uv: p => { const d = sub(p, p00); return [dot(d, e1), dot(d, e2)]; }, gap: p => Math.abs(dotSub(p, p00, nn)), closed: false, planar: true, ku: 1, kv: 1 };
}

const _lmQ = /*#__PURE__*/ new Float64Array(3);
const _lmQa = /*#__PURE__*/ new Float64Array(3);
const _lmQb = /*#__PURE__*/ new Float64Array(3);
const _lmNq = /*#__PURE__*/ new Float64Array(3);
const _gapQ = /*#__PURE__*/ new Float64Array(3);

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
 * Measure the maximum distance (mm) of any sampled edge point from the surface of an incident
 * face, matching `strictGeometry`'s sampling without running loop-crossing, sliver, or solid-pinch checks.
 */
export function measureMaximumEdgeSurfaceGap(brep: Brep, maps: Maps): number {
  let maximumEdgeSurfaceGapMM = 0;
  for (const face of brep.faces) {
    if (face.surface.kind === 'facets') continue;
    const mapper = planeMapper(face) ?? surfaceMapper(face);
    for (const lid of face.loops) {
      const loop = maps.loops.get(lid); if (!loop) continue;
      for (const cid of loop.coedges) {
        const c = maps.coedges.get(cid), e = c && maps.edges.get(c.edge); if (!c || !e) continue;
        const at = curveEvaluator(e.curve), [t0, t1] = curveDomain(e.curve), line = isLineCurve(e.curve), n = line ? SAMPLES_LINE : SAMPLES_CURVE;
        const stations = mapper.planar ? rationalEdgeStations(e.curve, n) : undefined;
        const samples = stations?.length ?? n;
        let hint: XY | null = null;
        for (let k = 0; k < samples; k++) {
          const f = k / (n - 1);
          const t = isForward(c)
            ? stations?.[k] ?? (k === n - 1 ? t1 : t0 + (t1 - t0) * f)
            : stations?.[samples - 1 - k] ?? (k === n - 1 ? t0 : t1 - (t1 - t0) * f);
          const p = at(t), q = mapper.uv(p, hint), gap = mapper.gap(p, q);
          hint = q;
          if (gap > maximumEdgeSurfaceGapMM) maximumEdgeSurfaceGapMM = gap;
        }
      }
    }
  }
  return maximumEdgeSurfaceGapMM;
}

/**
 * Strict geometric check for a pure-facet B-rep (tolerance caps + polyline-edge-on-patch membership),
 * avoiding curved-surface Newton and solid-pinch validators in export-only bundles.
 */
export function checkFacetBrepStrictGeometry(
  brep: Brep,
  maps: Maps,
  addIssue: (kind: string, detail: string) => void,
): void {
  let size = 1;
  for (const v of brep.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  const cap = TOLERANCE_CAP * Math.max(1, size);
  for (const e of brep.edges) if (e.tolerance > cap) addIssue('tolerance', `edge ${e.id} tolerance ${e.tolerance} mm is past the cap ${cap} mm`);
  for (const v of brep.vertices) if (v.tolerance > cap) addIssue('tolerance', `vertex ${v.id} tolerance ${v.tolerance} mm is past the cap ${cap} mm`);
  for (const face of brep.faces) {
    if (face.surface.kind === 'facets') {
      facetEdgesOnPatch(face, face.surface.positions, maps, addIssue);
    }
  }
}
