import { circleFromCommonWeightGauge } from './brep-circle-gauge.js';
import type { BrepCoedge } from './brep-core.js';
import { curveEvaluator, curveDomain } from '../core/math.js';
import type { Curve, FacetPatch, Point, XY } from '../types.js';
import { cross, dot, sub, unit, clamp, dir3, midpoint3, triCross, scale, div3, addScaled } from '../core/vec3.js';
import { rationalEdgeStations } from './compressed-edge-stations.js';

import { isLineCurve } from './brep-core.js';

import { incMapCount } from '../core/kernel-ssot-utils.js';

export interface BrepMeshFace { readonly faceId: string; readonly kind: 'planar' | 'ruled' | 'trimmed' | 'facet'; readonly vertexOffset: number; readonly vertexCount: number; readonly indexOffset: number; readonly indexCount: number }
export interface BrepMeshEdge { readonly edgeId: string; readonly points: Float64Array }
export interface BrepMesh { readonly positions: Float64Array; readonly normals: Float64Array; readonly indices: Uint32Array; readonly faces: readonly BrepMeshFace[]; readonly edges: readonly BrepMeshEdge[] }
export interface BrepTessellationOptions { readonly segmentsPerQuarter?: number }
/** Internal optional preparation only. It must not mutate source or choose geometry. */
export type NativeMeshPreparationKind = 'source-records' | 'edge-stations' | 'boundary' | 'face-points' | 'face-triangles' | 'adjacency' | 'unfold-entries' | 'diagonals' | 'segment-entries' | 'seed-records' | 'local-seeds' | 'turning-axis' | 'turning-pairs' | 'legalize-depth' | 'joined-vertices' | 'joined-triangles';
export interface NativeMeshPreparationGuard { check(kind: NativeMeshPreparationKind, owner: string, nextCount: number): void }

export interface FaceParameters {
  readonly uv: readonly XY[]; readonly at: (u: number, v: number) => Point;
  /** Exact cylinder-frame differential and projection, all in the same arc-length/height coordinates. */
  readonly analytic?: {
    partials(u: number, v: number): readonly [Point, Point];
    project(point: Point, seed: readonly [number, number]): XY;
    projectDerivative(point: Point, derivative: Point): XY;
  };
  /** The triangles covering the domain (local indices) when they differ from the mesh's: on a pole side, those collapsed in space. */
  readonly domain?: readonly (readonly [number, number, number])[];
  /** `uv` is the surface's own (u, v), `at` its own evaluator: its knots and domain apply (FRk8b, D167). Else a frame's (a ruled wall's) parameters. */
  readonly own?: true;
}
/** The mesh with, for the faces triangulated in a parameter domain, each vertex's (u, v) there; `only`: just those faces (their edges sampled as for the whole B-rep). */
/** An edge's stretch between two of its samples: its curve, and the parameters at `from` (a sample point) and at the other end. */
export interface EdgeSegment { readonly curve: Curve; readonly from: Point; readonly tFrom: number; readonly tTo: number }

export const isLine = (c: Curve) => isLineCurve(c);

/**
 * A rational quadratic circular arc (spans of control points P2s, P2s+1, P2s+2 with one common positive endpoint weight):
 * centre, radius, and a frame fixed by the plane alone (canonical normal; first axis from world X),
 * so every circle in one plane shares it.
 */
export function circleOf(curve: Curve): { c: Point; r: number; e1: Point; e2: Point; spans: { k0: number; k1: number; phi: number }[]; a0: number; sign: number } | null {
  return unitCircleOf(curve) ?? circleFromCommonWeightGauge(curve, unitCircleOf);
}

/** Original unit-weight recognition, including its arithmetic and admission order. */
function unitCircleOf(curve: Curve): ReturnType<typeof circleOf> {
  const p = curve.controlPoints, w = curve.weights, n = (p.length - 1) / 2;
  if (curve.degree !== 2 || !Number.isInteger(n) || n < 1 || curve.knots.length !== 2 * n + 4) return null;
  const spans: { k0: number; k1: number; phi: number }[] = [];
  for (let s = 0; s < n; s++) {
    if (Math.abs(w[2 * s] - 1) > 1e-12 || Math.abs(w[2 * s + 2] - 1) > 1e-12 || !(w[2 * s + 1] > 0 && w[2 * s + 1] < 1)) return null;
    spans.push({ k0: curve.knots[2 + 2 * s], k1: curve.knots[3 + 2 * s], phi: 2 * Math.acos(w[2 * s + 1]) });
  }
  // Centre: P0 + (M − P0) scaled, where M is the chord midpoint and P1 the tangent intersection.
  const P0 = p[0], P1 = p[1], P2 = p[2], M: Point = midpoint3(P0, P2);
  const half = spans[0].phi / 2, h = Math.hypot(...sub(M, P1)); if (h === 0) return null;
  const r = Math.hypot(...sub(P0, M)) / Math.sin(half), toward = dir3(M, P1), d = r / Math.cos(half);
  const c: Point = addScaled(P1, toward, d);
  for (let s = 0; s <= n; s++) if (Math.abs(Math.hypot(...sub(p[2 * s], c)) - r) > 1e-9 * Math.max(1, r)) return null;
  let nrm = unit(triCross(c, P0, P2));
  const big = [0, 1, 2].reduce((m, i) => Math.abs(nrm[i]) > Math.abs(nrm[m]) ? i : m, 0), sign = nrm[big] > 0 ? 1 : -1;
  nrm = scale(nrm, sign);
  let e1: Point = [1 - nrm[0] * nrm[0], -nrm[0] * nrm[1], -nrm[0] * nrm[2]];
  if (Math.hypot(...e1) < 0.5) e1 = [-nrm[1] * nrm[0], 1 - nrm[1] * nrm[1], -nrm[1] * nrm[2]];
  e1 = unit(e1); const e2 = cross(nrm, e1), q = sub(P0, c);
  return { c, r, e1, e2, spans, a0: Math.atan2(dot(q, e2), dot(q, e1)), sign };
}

/**
 * Scale-invariant geometric sagitta tolerance for shallow circular/revolved arcs (`< 90°`):
 * caps chord deviation at `0.002 * refScale / perQuarter` so shallow optical domes and lenses
 * subdivide smoothly while leaving tiny tooth fillets (e.g. worm-wheel arcs with sagitta <= 0.012 mm
 * on ~145 mm bodies) and regular >= 90° arcs completely untouched (#6052).
 */
export function shallowArcSagittaTol(refScale: number, perQuarter: number): number {
  const s = Number.isFinite(refScale) && refScale > 0 ? refScale : 1;
  const q = Number.isFinite(perQuarter) && perQuarter >= 1 ? perQuarter : 8;
  return (0.002 * s) / q;
}

/** Evaluates a circular arc's parameter `t` at angular offset `beta` (`0 < beta < total`) from its start. */
function circleParamAtBeta(spans: readonly { k0: number; k1: number; phi: number }[], beta: number): number {
  let acc = 0, s = 0;
  while (s < spans.length - 1 && acc + spans[s].phi < beta) acc += spans[s++].phi;
  const sp = spans[s];
  const tau = (Math.tan((beta - acc - sp.phi / 2) / 2) / Math.tan(sp.phi / 4) + 1) / 2;
  return sp.k0 + (sp.k1 - sp.k0) * clamp(tau, 0, 1);
}

/**
 * Parameters along an edge: its ends for a line; for a circular arc, the points of one angular grid
 * (shared by all circles of a plane) — internally tangent circles then sample as scaled copies of each
 * other about the tangent point, so their polylines never cross; shallow arcs whose chord sagitta
 * exceeds `shallowArcSagittaTol` refine on a power-of-two sub-grid; otherwise by the control polygon's
 * turning angle.
 */
export function edgeParameters(
  curve: Curve,
  perQuarter: number,
  capacity?: NativeMeshPreparationGuard,
  owner = '',
  brepScale = 0,
  onShallowSagittaRefined?: () => void,
): number[] {
  const [t0, t1] = curveDomain(curve);
  if (isLine(curve)) { capacity?.check('edge-stations', owner, 2); return [t0, t1]; }
  // A polyline (a facet face's edge): exactly its corners, the mesh vertices both faces share — any other
  // sample would leave a crack or a T-junction against the facets.
  if (curve.degree === 1) { const out: number[] = []; for (const k of curve.knots) if (out[out.length - 1] !== k) { capacity?.check('edge-stations', owner, out.length + 1); out.push(k); } return out; }
  const circle = circleOf(curve);
  if (circle) {
    const step = Math.PI / 2 / perQuarter, total = circle.spans.reduce((a, s) => a + s.phi, 0);
    const dir = circle.sign, from = circle.a0;
    const sampleGrid = (gridStep: number): { params: number[]; maxGap: number } => {
      const out = [t0];
      let prevBeta = 0, maxGap = 0;
      const first = dir > 0 ? Math.ceil(from / gridStep) : Math.floor(from / gridStep);
      for (let k = first; ; k += dir) {
        const beta = (k * gridStep - from) * dir;
        if (beta >= total - gridStep / 4) break;
        if (beta <= gridStep / 4) continue;
        if (beta - prevBeta > maxGap) maxGap = beta - prevBeta;
        prevBeta = beta;
        capacity?.check('edge-stations', owner, out.length + 1);
        out.push(circleParamAtBeta(circle.spans, beta));
      }
      if (total - prevBeta > maxGap) maxGap = total - prevBeta;
      capacity?.check('edge-stations', owner, out.length + 1);
      out.push(t1);
      return { params: out, maxGap };
    };
    const base = sampleGrid(step);
    // Shallow circular arc sagitta guard (#6052): an arc with total angle < 90° (e.g. a watch crystal
    // dome with R=105 mm, r=18.1 mm, angle=9.93° < 11.25°) can collapse to 1 segment with large chord
    // error. Refine on a power-of-two sub-grid (keeping internally tangent circles aligned) until
    // per-segment sagitta <= shallowArcSagittaTol.
    if (total > 1e-9 && total < Math.PI / 2 - 1e-6) {
      const maxSegSag = circle.r * (1 - Math.cos(Math.min(Math.PI, base.maxGap) / 2));
      const arcChord = 2 * circle.r * Math.sin(total / 2);
      const refScale = brepScale > 0 ? brepScale : Math.max(1e-6, arcChord * 2);
      const sagTol = shallowArcSagittaTol(refScale, perQuarter);
      if (maxSegSag > sagTol && circle.r > sagTol) {
        const targetPhi = 2 * Math.acos(clamp(1 - sagTol / circle.r, -1, 1));
        const maxSegs = Math.max(16, perQuarter * 4);
        const desiredStep = Math.min(total * 0.5, Math.max(total / maxSegs, targetPhi));
        let subDiv = 2;
        while (step / subDiv > desiredStep) subDiv *= 2;
        onShallowSagittaRefined?.();
        return sampleGrid(step / subDiv).params;
      }
    }
    return base.params;
  }
  let turning = 0; const p = curve.controlPoints;
  for (let i = 1; i + 1 < p.length; i++) {
    const a = dir3(p[i], p[i - 1]), b = dir3(p[i + 1], p[i]);
    turning += Math.acos(clamp(dot(a, b), -1, 1));
  }
  // Fitted high-CP NURBS curves on tiny segments (e.g. near-tangent cylinder intersections) can exhibit
  // control-polygon Gibbs oscillation whose raw leg-to-leg turning exceeds the actual evaluated curve's
  // turning by orders of magnitude (#4386, #4389). By B-spline variation-diminishing, the curve turns no
  // more than its control polygon; when a multi-span curve reports > π turning or is a short micro-edge
  // relative to the B-rep scale, measure true evaluated chord deviation and turning so micro-edges are
  // never over-subdivided into sub-1e-12 mm² degenerate boundary triangles (whose chord-triangle area
  // scales as chordLen * maxDev / (2 * n³)).
  const endChordLen = p.length >= 2 ? Math.hypot(p[p.length - 1][0] - p[0][0], p[p.length - 1][1] - p[0][1], p[p.length - 1][2] - p[0][2]) : 0;
  const isShortMultiSpan = p.length > curve.degree + 4 && brepScale > 0 && endChordLen > 0 && endChordLen <= 1e-3 * brepScale;
  let areaCapN = Infinity;
  let shortGuard: { ev: (t: number) => Point; minTriArea: number; canCollapseToChord: boolean } | null = null;
  if (p.length > curve.degree + 4 && (turning > Math.PI || isShortMultiSpan)) {
    const ev = curveEvaluator(curve);
    const sampleCount = clamp(p.length, 16, 256);
    const pts: Point[] = new Array(sampleCount + 1);
    let chordScale = brepScale;
    for (let k = 0; k <= sampleCount; k++) {
      const pt = ev(k === sampleCount ? t1 : t0 + (t1 - t0) * k / sampleCount);
      pts[k] = pt;
      if (brepScale <= 0) {
        chordScale = Math.max(chordScale, Math.abs(pt[0]), Math.abs(pt[1]), Math.abs(pt[2]));
      }
    }
    const pStart = pts[0], pEnd = pts[sampleCount];
    const chordVec = sub(pEnd, pStart);
    const chordLen = Math.hypot(chordVec[0], chordVec[1], chordVec[2]);
    let maxDev = 0;
    if (chordLen > 0) {
      const invLen2 = 1 / (chordLen * chordLen);
      for (let k = 1; k < sampleCount; k++) {
        const rel = sub(pts[k], pStart);
        const proj = clamp(dot(rel, chordVec) * invLen2, 0, 1);
        const dx = rel[0] - chordVec[0] * proj;
        const dy = rel[1] - chordVec[1] * proj;
        const dz = rel[2] - chordVec[2] * proj;
        const dev = Math.hypot(dx, dy, dz);
        if (dev > maxDev) maxDev = dev;
      }
      const refScale = brepScale > 0 ? brepScale : Math.max(1, chordScale);
      const chordDevTol = 1e-6 * refScale;
      const minTriArea = 4e-12 * Math.min(1, refScale * refScale);
      const singleMidArea = 0.5 * chordLen * maxDev;
      // For a smooth arc of chord L and sagitta h subdivided into n segments, the triangle formed
      // by three consecutive stations has area ≈ 4 L h / n³ = 8 * singleMidArea / n³ (exact at n = 2).
      // If even n = 2 falls below minTriArea AND the curve lies within chordDevTol of its chord,
      // emit [t0, t1]; otherwise cap n so boundary chord triangles stay above minTriArea (#4389).
      const minMicroSegLen = 1e-4 * Math.min(1, refScale);
      if (maxDev <= chordDevTol && (singleMidArea < minTriArea || (isShortMultiSpan && chordLen <= 2 * minMicroSegLen))) {
        capacity?.check('edge-stations', owner, 2);
        return [t0, t1];
      }
      if (isShortMultiSpan || maxDev <= chordDevTol) {
        areaCapN = Math.max(2, Math.floor(2 * Math.cbrt(singleMidArea / minTriArea)));
        shortGuard = { ev, minTriArea, canCollapseToChord: maxDev <= chordDevTol };
        if (isShortMultiSpan && maxDev <= 10 * chordDevTol) {
          const lenCapN = Math.floor(chordLen / minMicroSegLen);
          if (lenCapN <= 1) {
            capacity?.check('edge-stations', owner, 2);
            return [t0, t1];
          }
          areaCapN = Math.min(areaCapN, lenCapN);
        }
      }
    }
    if (turning > Math.PI) {
      const minSeg = 1e-12 * Math.max(1, chordScale);
      let evalTurning = 0;
      let prevDir: Point | null = null;
      let prevPt = pts[0];
      for (let k = 1; k <= sampleCount; k++) {
        const d = sub(pts[k], prevPt);
        const len = Math.hypot(d[0], d[1], d[2]);
        if (len <= minSeg) continue;
        const dir: Point = div3(d, len);
        if (prevDir) evalTurning += Math.acos(clamp(dot(prevDir, dir), -1, 1));
        prevDir = dir;
        prevPt = pts[k];
      }
      turning = Math.min(turning, evalTurning);
    }
  }
  let n = Math.min(areaCapN, Math.max(2, Math.ceil(turning / (Math.PI / 2) * perQuarter)));
  const buildStations = (segCount: number): number[] => {
    capacity?.check('edge-stations', owner, segCount + 1);
    return rationalEdgeStations(curve, segCount + 1, capacity ? next => capacity.check('edge-stations', owner, next) : undefined)
      ?? Array.from({ length: segCount + 1 }, (_, k) => k === segCount ? t1 : t0 + (t1 - t0) * k / segCount);
  };
  let stations = buildStations(n);
  // Exact consecutive-station triangle-area guard for micro-edges (#4595): the asymptotic circular-arc
  // bound above can overestimate the smallest actual chord triangle when curvature varies along a
  // micro-edge (e.g. 45° near-tangent cylinder intersections). Coarsen n until every consecutive
  // station triple stays safely above minTriArea (collapsing to [t0, t1] when within chordDevTol).
  if (shortGuard && stations.length >= 3) {
    const { ev, minTriArea, canCollapseToChord } = shortGuard;
    const hasTinyTriple = (ts: readonly number[]): boolean => {
      const qs = ts.map(ev);
      for (let k = 1; k + 1 < qs.length; k++) {
        const a = qs[k - 1], b = qs[k], c = qs[k + 1];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (area < minTriArea) return true;
      }
      return false;
    };
    while (n > 2 && hasTinyTriple(stations)) {
      n = Math.max(2, Math.floor(n / 2));
      stations = buildStations(n);
    }
    if (canCollapseToChord && stations.length >= 3 && hasTinyTriple(stations)) {
      capacity?.check('edge-stations', owner, 2);
      return [t0, t1];
    }
  }
  return stations;
}


export function segmentKey(a: ArrayLike<number>, b: ArrayLike<number>): string {
  const p = `${a[0]},${a[1]},${a[2]}`, q = `${b[0]},${b[1]},${b[2]}`;
  return p < q ? `${p}|${q}` : `${q}|${p}`;
}


export function withoutSpurs(ids: readonly string[], coedges: ReadonlyMap<string, BrepCoedge>): readonly string[] {
  const out: string[] = [];
  for (const id of ids) {
    const c = coedges.get(id)!, l = out.length ? coedges.get(out[out.length - 1])! : null;
    if (l && l.edge === c.edge && l.sense !== c.sense) out.pop(); else out.push(id);
  }
  let i = 0, j = out.length - 1;
  for (; i < j; i++, j--) { const a = coedges.get(out[i])!, b = coedges.get(out[j])!; if (a.edge !== b.edge || a.sense === b.sense) break; }
  return j - i + 1 >= 2 ? (i === 0 ? out : out.slice(i, j + 1)) : ids;
}
/**
 * A curved face's diagonals between two boundary points (of the first `boundary` points) that another face's mesh has too
 * — an edge's chord (a box's edge inside a cylinder, between two points where it leaves the wall: L4 fuzz 20261025 case
 * 184), or another face's diagonal (a lens two faces bound between the same trims: cases 99 and 126; D246) — bisected on the
 * surface at their (u, v) middle, with the triangles beside them (in `tris`, and in `domain` when given): the mesh would
 * use such a chord four times. `taken`: the edges' chords by key; `diagonals`: the other faces' so far (key → face),
 * this one's added. How many were bisected (their points appended to `pts` and `uv`).
 */
export function splitTakenDiagonals(faceId: string, pts: Point[], uv: XY[], tris: [number, number, number][], domain: [number, number, number][] | null, boundary: number, at: (u: number, v: number) => Point, taken: ReadonlyMap<string, unknown>, diagonals: Map<string, string>, capacity?: NativeMeshPreparationGuard): number {
  const uses = new Map<number, number>();
  for (const t of tris) for (let e = 0; e < 3; e++) {
    const a = t[e], b = t[(e + 1) % 3]; if (a >= boundary || b >= boundary) continue;
    const k = a < b ? a * 1e7 + b : b * 1e7 + a; capacity?.check('adjacency', faceId, uses.size + (uses.has(k) ? 0 : 1)); incMapCount(uses, k);
  }
  const mine: string[] = [];
  let split = 0;
  for (const [k, n] of uses) {
    if (n !== 2) continue;
    const a = Math.floor(k / 1e7), b = k - a * 1e7, A = pts[a], B = pts[b];
    if (A[0] === B[0] && A[1] === B[1] && A[2] === B[2]) continue;
    capacity?.check('diagonals', '', mine.length + diagonals.size + 1);
    const key = segmentKey(A, B);
    const owner = diagonals.get(key);
    if (!taken.has(key) && (owner === undefined || owner === faceId)) { mine.push(key); continue; }
    const m = pts.length, mid: XY = [(uv[a][0] + uv[b][0]) / 2, (uv[a][1] + uv[b][1]) / 2];
    capacity?.check('face-points', faceId, pts.length + 1); pts.push(at(mid[0], mid[1])); uv.push(mid);
    bisectAt(tris, a, b, m, capacity, faceId);
    if (domain) bisectAt(domain, a, b, m, capacity, faceId);
    split++;
  }
  for (const key of mine) diagonals.set(key, faceId);
  return split;
}
/** Each triangle of `tris` with the edge a–b split at point m, its winding kept. */
export function bisectAt(tris: [number, number, number][], a: number, b: number, m: number, capacity?: NativeMeshPreparationGuard, faceId = ''): void {
  for (let t = 0, n = tris.length; t < n; t++) {
    const tri = tris[t], i = tri.indexOf(a), j = tri.indexOf(b); if (i < 0 || j < 0) continue;
    const c = tri[3 - i - j], [x, y] = j === (i + 1) % 3 ? [a, b] : [b, a];
    capacity?.check('face-triangles', faceId, tris.length + 1); tris[t] = [x, m, c]; tris.push([m, y, c]);
  }
}
/** Sides of a patch's domain that collapse to one point (poles): `along` is the coordinate that varies. */

export const edgeKey = (a: number, b: number) => a < b ? a * 1e7 + b : b * 1e7 + a;

/**
 * Open-addressed 2-slot edge-to-triangle adjacency keyed directly by integer vertex pairs (lo, hi).
 * Eliminates HeapNumber boxing from `edgeKey` + V8 Map overhead while preserving exact insertion order,
 * duplicate suppression, and `capacity.check('adjacency', ...)` semantics, with a lazy overflow map
 * only if a degenerate non-manifold edge ever has > 2 incident triangles.
 */
export function createEdgeAdjacency(initialEdges: number, faceId: string, capacity?: NativeMeshPreparationGuard) {
  let cap = 64;
  const target = Math.max(64, initialEdges * 2);
  while (cap < target) cap <<= 1;
  let mask = cap - 1;
  let eLo = new Int32Array(cap).fill(-1);
  let eHi = new Int32Array(cap);
  let s0 = new Int32Array(cap).fill(-1);
  let s1 = new Int32Array(cap).fill(-1);
  let count = 0;
  let extra: Map<number, number[]> | null = null;
  const grow = () => {
    const oldCap = cap;
    const oldLo = eLo, oldHi = eHi, old0 = s0, old1 = s1;
    const oldExtra = extra;
    cap = oldCap << 1;
    mask = cap - 1;
    eLo = new Int32Array(cap).fill(-1);
    eHi = new Int32Array(cap);
    s0 = new Int32Array(cap).fill(-1);
    s1 = new Int32Array(cap).fill(-1);
    extra = oldExtra ? new Map<number, number[]>() : null;
    for (let i = 0; i < oldCap; i++) {
      const lo = oldLo[i];
      if (lo === -1) continue;
      const hi = oldHi[i];
      let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
      while (eLo[h] !== -1) h = (h + 1) & mask;
      eLo[h] = lo;
      eHi[h] = hi;
      s0[h] = old0[i];
      s1[h] = old1[i];
      if (oldExtra) {
        const ex = oldExtra.get(i);
        if (ex) extra!.set(h, ex);
      }
    }
  };
  const findSlot = (a: number, b: number): number => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) return h;
      if (k === -1) return -1;
      h = (h + 1) & mask;
    }
  };
  const linkEdge = (a: number, b: number, t: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) break;
      if (k === -1) {
        capacity?.check('adjacency', faceId, count + 1);
        if ((count + 1) * 2 > cap) {
          grow();
          h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
          while (eLo[h] !== -1) h = (h + 1) & mask;
        }
        count++;
        eLo[h] = lo;
        eHi[h] = hi;
        s0[h] = t;
        return;
      }
      h = (h + 1) & mask;
    }
    const v0 = s0[h];
    if (v0 === -1) { s0[h] = t; return; }
    if (v0 === t) return;
    const v1 = s1[h];
    if (v1 === -1) { s1[h] = t; return; }
    if (v1 === t) return;
    let ex = extra?.get(h);
    if (!ex) {
      if (!extra) extra = new Map();
      ex = [];
      extra.set(h, ex);
    }
    if (!ex.includes(t)) ex.push(t);
  };
  const unlinkEdge = (a: number, b: number, t: number) => {
    const slot = findSlot(a, b);
    if (slot === -1) return;
    if (s0[slot] === t) {
      s0[slot] = s1[slot];
      const ex = extra?.get(slot);
      if (ex && ex.length > 0) {
        s1[slot] = ex.shift()!;
        if (ex.length === 0) extra!.delete(slot);
      } else {
        s1[slot] = -1;
      }
      return;
    }
    if (s1[slot] === t) {
      const ex = extra?.get(slot);
      if (ex && ex.length > 0) {
        s1[slot] = ex.shift()!;
        if (ex.length === 0) extra!.delete(slot);
      } else {
        s1[slot] = -1;
      }
      return;
    }
    const ex = extra?.get(slot);
    if (ex) {
      const idx = ex.indexOf(t);
      if (idx >= 0) {
        ex.splice(idx, 1);
        if (ex.length === 0) extra!.delete(slot);
      }
    }
  };
  const link = (a: number, b: number, c: number, t: number) => {
    linkEdge(a, b, t);
    linkEdge(b, c, t);
    linkEdge(c, a, t);
  };
  const unlink = (a: number, b: number, c: number, t: number) => {
    unlinkEdge(a, b, t);
    unlinkEdge(b, c, t);
    unlinkEdge(c, a, t);
  };
  const replaceEdge = (a: number, b: number, fromT: number, toT: number) => {
    const slot = findSlot(a, b);
    if (slot === -1) { linkEdge(a, b, toT); return; }
    if (extra !== null && extra.has(slot)) {
      unlinkEdge(a, b, fromT);
      linkEdge(a, b, toT);
      return;
    }
    const v0 = s0[slot], v1 = s1[slot];
    if (v0 === fromT) {
      if (v1 === -1) { s0[slot] = toT; }
      else if (v1 === toT) { s0[slot] = toT; s1[slot] = -1; }
      else { s0[slot] = v1; s1[slot] = toT; }
    } else if (v1 === fromT) {
      s1[slot] = v0 === toT ? -1 : toT;
    } else {
      linkEdge(a, b, toT);
    }
  };
  const linkBoth = (a: number, b: number, t0: number, t1: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) {
        if (s0[h] === -1 && (extra === null || !extra.has(h))) {
          s0[h] = t0;
          s1[h] = t1;
          return;
        }
        linkEdge(a, b, t0);
        linkEdge(a, b, t1);
        return;
      }
      if (k === -1) {
        capacity?.check('adjacency', faceId, count + 1);
        if ((count + 1) * 2 > cap) {
          grow();
          h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
          while (eLo[h] !== -1) h = (h + 1) & mask;
        }
        count++;
        eLo[h] = lo;
        eHi[h] = hi;
        s0[h] = t0;
        s1[h] = t1;
        return;
      }
      h = (h + 1) & mask;
    }
  };
  /** Updates only the 4 edges modified by flipping shared diagonal (x, y) of (x, y, c) & (y, x, d) to (c, x, d) & (d, y, c). */
  const flipQuad = (t: number, o: number, x: number, y: number, c: number, d: number) => {
    const slotXY = findSlot(x, y);
    if (slotXY !== -1 && (extra === null || !extra.has(slotXY))
      && ((s0[slotXY] === t && s1[slotXY] === o) || (s0[slotXY] === o && s1[slotXY] === t))) {
      s0[slotXY] = -1;
      s1[slotXY] = -1;
    } else {
      unlinkEdge(x, y, t);
      unlinkEdge(x, y, o);
    }
    replaceEdge(y, c, t, o);
    replaceEdge(x, d, o, t);
    linkBoth(c, d, t, o);
  };
  /** Updates edges for splitting triangle t=(x, y, c) at midpoint m into t=(x, m, c) and nt=(m, y, c). Edge (c, x) stays on t. */
  const splitTri = (t: number, nt: number, x: number, y: number, c: number, m: number) => {
    unlinkEdge(x, y, t);
    replaceEdge(y, c, t, nt);
    linkEdge(x, m, t);
    linkEdge(m, y, nt);
    linkBoth(m, c, t, nt);
  };
  const across = (t: number, a: number, b: number): number | undefined => {
    const slot = findSlot(a, b);
    if (slot === -1) return undefined;
    const t0 = s0[slot];
    if (t0 === -1) return undefined;
    if (t0 !== t) return t0;
    const t1 = s1[slot];
    return t1 !== -1 ? t1 : undefined;
  };
  const isInterior = (a: number, b: number): boolean => {
    const slot = findSlot(a, b);
    return slot !== -1 && s1[slot] !== -1 && (extra === null || !extra.has(slot));
  };
  const forEachIncident = (a: number, b: number, fn: (t: number) => void) => {
    const slot = findSlot(a, b);
    if (slot === -1) return;
    const t0 = s0[slot];
    if (t0 === -1) return;
    const t1 = s1[slot];
    const ex = extra?.get(slot);
    if (!ex) {
      fn(t0);
      if (t1 !== -1) fn(t1);
      return;
    }
    const snapshot = [t0, t1, ...ex];
    for (let i = 0; i < snapshot.length; i++) fn(snapshot[i]);
  };
  return { link, unlink, flipQuad, splitTri, across, isInterior, forEachIncident };
}


/** The faces' meshes as one (each face's local indices offset by the vertices before it). */
export function joined(parts: readonly { positions: number[]; normals: number[]; indices: number[]; faces: BrepMeshFace[] }[], capacity?: NativeMeshPreparationGuard): Pick<BrepMesh, 'positions' | 'normals' | 'indices' | 'faces'> {
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.positions.length; ni += p.indices.length; }
  capacity?.check('joined-vertices', '', nv / 3); capacity?.check('joined-triangles', '', ni / 3);
  const positions = new Float64Array(nv), normals = new Float64Array(nv), indices = new Uint32Array(ni), faces: BrepMeshFace[] = [];
  let v = 0, i = 0;
  for (const p of parts) {
    positions.set(p.positions, v); normals.set(p.normals, v);
    const base = v / 3; for (let k = 0; k < p.indices.length; k++) indices[i + k] = p.indices[k] + base;
    for (const f of p.faces) faces.push({ ...f, vertexOffset: f.vertexOffset + base, indexOffset: f.indexOffset + i });
    v += p.positions.length; i += p.indices.length;
  }
  return { positions: positions, normals, indices, faces };
}


/**
 * A facet face's triangles into the mesh: positions as they are, each vertex's normal the area-weighted sum of
 * its triangles' (smooth within the face, so a curved mesh region shades smooth and its creases stay at region
 * edges), winding and normals turned over for a reversed face. Typed-array loops, no per-vertex objects.
 */
export function emitFacets(faceId: string, f: FacetPatch, forward: boolean, positions: number[], normals: number[], indices: number[], faces: BrepMeshFace[], capacity?: NativeMeshPreparationGuard): void {
  capacity?.check('face-points', faceId, f.positions.length / 3); capacity?.check('face-triangles', faceId, f.indices.length / 3);
  const P = f.positions, X = f.indices, nv = P.length / 3, base = positions.length / 3, indexOffset = indices.length, acc = new Float64Array(P.length);
  for (let i = 0; i < P.length; i++) positions.push(P[i]);
  for (let t = 0; t < X.length; t += 3) {
    const a = X[t], b = forward ? X[t + 1] : X[t + 2], c = forward ? X[t + 2] : X[t + 1];
    indices.push(base + a, base + b, base + c);
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2], vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    acc[3 * a] += x; acc[3 * a + 1] += y; acc[3 * a + 2] += z; acc[3 * b] += x; acc[3 * b + 1] += y; acc[3 * b + 2] += z; acc[3 * c] += x; acc[3 * c + 1] += y; acc[3 * c + 2] += z;
  }
  for (let v = 0; v < nv; v++) { const x = acc[3 * v], y = acc[3 * v + 1], z = acc[3 * v + 2], l = Math.hypot(x, y, z) || 1; normals.push(x / l, y / l, z / l); }
  faces.push({ faceId, kind: 'facet', vertexOffset: base, vertexCount: nv, indexOffset, indexCount: indices.length - indexOffset });
}
