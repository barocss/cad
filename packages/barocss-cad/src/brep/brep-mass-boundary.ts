import { assertBoundaryBindings, faceBoundaryContradiction } from './brep-boundary-binding-internal.js';
import { planar, polesOf, segmentKey, tessellateBrepWithParameters, type FaceParameters } from './brep-tessellate.js';
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import { curveD1Evaluator, type CurveD1Result } from '../core/derivatives.js';
import type { Brep, BrepFace } from './brep-core.js';
import type { Curve, Point, Surface } from '../types.js';
import { facetIntegrals } from '../mesh/facet-patch.js';
import type { FacetPatch } from '../types.js';
import { cross, dot, sub } from '../core/vec3.js';
import { gauss } from '../core/quadrature.js';
import { balancedQuadraticRule } from './balanced-quadratic-stations.js';
import { compressedChordRules, type SpanRule } from './compressed-edge-stations.js';
import type { Maps } from './brep-mass-quadrature.js';

type XY = readonly [number, number];

export function wholePatchTest(brep: Brep): (face: BrepFace) => boolean {
  const maps: Maps = { loops: new Map(brep.loops.map(l => [l.id, l])), coedges: new Map(brep.coedges.map(c => [c.id, c])), edges: new Map(brep.edges.map(e => [e.id, e])) };
  return face => face.surface.kind === 'surface' && !faceBoundaryContradiction(brep, face) && wholePatch(face, maps);
}
const _sideTmp = new Float64Array(3);
const _sideTmp2 = new Float64Array(3);
const _sideEndA = new Float64Array(3);
const _sideEndB = new Float64Array(3);
interface BoundarySide {
  readonly k: number;
  readonly linear: boolean;
  readonly pts: Float64Array; // 6 floats (A, B) when linear, else 3 * (ISO_SAMPLES + 1)
  readonly len: number;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
}
function sideControlBox(S: Surface, k: number, U: readonly number[], V: readonly number[], lo: Point, hi: Point): [number, number, number, number, number, number] {
  const cp = S.controlPoints, nu = cp.length, nv = cp[0].length;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  if (k === 0 && S.knotsU[0] === U[0]) {
    const row = cp[0];
    for (let j = 0; j < nv; j++) { const p = row[j]; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2]; }
    return [x0, y0, z0, x1, y1, z1];
  }
  if (k === 1 && S.knotsU[S.knotsU.length - 1] === U[1]) {
    const row = cp[nu - 1];
    for (let j = 0; j < nv; j++) { const p = row[j]; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2]; }
    return [x0, y0, z0, x1, y1, z1];
  }
  if (k === 2 && S.knotsV[0] === V[0]) {
    for (let i = 0; i < nu; i++) { const p = cp[i][0]; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2]; }
    return [x0, y0, z0, x1, y1, z1];
  }
  if (k === 3 && S.knotsV[S.knotsV.length - 1] === V[1]) {
    const col = nv - 1;
    for (let i = 0; i < nu; i++) { const p = cp[i][col]; if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2]; }
    return [x0, y0, z0, x1, y1, z1];
  }
  return [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]];
}
function isSingleLinearNonRationalSide(S: Surface, k: number): boolean {
  if (k < 2) {
    if (S.degreeV !== 1 || S.controlPoints[0].length !== 2) return false;
    const row = S.weights[k === 0 ? 0 : S.weights.length - 1];
    return row[0] === row[1];
  }
  if (S.degreeU !== 1 || S.controlPoints.length !== 2) return false;
  const col = k === 2 ? 0 : S.weights[0].length - 1;
  return S.weights[0][col] === S.weights[1][col];
}
export function edgeProbesOf(edge: Brep['edges'][number], maps: Maps): { readonly probes: readonly Point[]; readonly length: number } {
  const cache = maps.edgeProbes ?? (maps.edgeProbes = new Map());
  let entry = cache.get(edge.id);
  if (entry) return entry;
  const curve = edge.curve;
  if (curve.degree === 1 && curve.controlPoints.length === 2 && curve.weights[0] === curve.weights[1]) {
    const a = curve.controlPoints[0], b = curve.controlPoints[1];
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const probes: Point[] = [];
    for (let i = 0; i <= 8; i++) {
      const f = i / 8;
      probes.push([a[0] + dx * f, a[1] + dy * f, a[2] + dz * f]);
    }
    entry = { probes, length: Math.hypot(dx, dy, dz) };
    cache.set(edge.id, entry);
    return entry;
  }
  const c = curveEvaluator(curve), [t0, t1] = curveDomain(curve);
  const probes: Point[] = [];
  let length = 0, last: Point | null = null;
  for (let k = 0; k <= EDGE_SAMPLES; k++) {
    const p = c(t0 + (t1 - t0) * k / EDGE_SAMPLES);
    if (k % (EDGE_SAMPLES / 8) === 0) probes.push(p);
    if (last) length += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]);
    last = p;
  }
  entry = { probes, length };
  cache.set(edge.id, entry);
  return entry;
}
export function wholePatch(face: BrepFace, maps: Maps): boolean {
  if (face.loops.length !== 1) return false;
  const S = face.surface as Surface, evInto = surfaceEvaluatorInto(S), { u: U, v: V } = surfaceDomain(S);
  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
  for (const row of S.controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  // A local half-extent, never larger than the old absolute-coordinate size. The 1 mm floor is compatibility policy.
  const size = Math.max(1, (hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2);
  // The four boundary iso-curves sampled once (exact 2-point segment for single-span non-rational linear sides).
  const sides: BoundarySide[] = [];
  let perimeter = 0;
  for (let k = 0; k < 4; k++) {
    if (isSingleLinearNonRationalSide(S, k)) {
      sidePointInto(evInto, U, V, k, 0, _sideEndA);
      sidePointInto(evInto, U, V, k, 1, _sideEndB);
      const pts = new Float64Array(6);
      pts[0] = _sideEndA[0]; pts[1] = _sideEndA[1]; pts[2] = _sideEndA[2];
      pts[3] = _sideEndB[0]; pts[4] = _sideEndB[1]; pts[5] = _sideEndB[2];
      const len = Math.hypot(pts[3] - pts[0], pts[4] - pts[1], pts[5] - pts[2]);
      sides.push({
        k, linear: true, pts, len,
        minX: pts[0] < pts[3] ? pts[0] : pts[3], minY: pts[1] < pts[4] ? pts[1] : pts[4], minZ: pts[2] < pts[5] ? pts[2] : pts[5],
        maxX: pts[0] > pts[3] ? pts[0] : pts[3], maxY: pts[1] > pts[4] ? pts[1] : pts[4], maxZ: pts[2] > pts[5] ? pts[2] : pts[5],
      });
      perimeter += len;
    } else {
      const pts = new Float64Array(3 * (ISO_SAMPLES + 1));
      for (let i = 0; i <= ISO_SAMPLES; i++) {
        sidePointInto(evInto, U, V, k, i / ISO_SAMPLES, _sideTmp);
        pts[3 * i] = _sideTmp[0]; pts[3 * i + 1] = _sideTmp[1]; pts[3 * i + 2] = _sideTmp[2];
      }
      const len = polylineLength(pts);
      const [minX, minY, minZ, maxX, maxY, maxZ] = sideControlBox(S, k, U, V, lo, hi);
      sides.push({ k, linear: false, pts, len, minX, minY, minZ, maxX, maxY, maxZ });
      perimeter += len;
    }
  }
  const tol = 1e-7 * size;
  // (The loop must also be as long as the boundary: a surface can stop short of the face its loop bounds.)
  let length = 0;
  for (const cid of maps.loops.get(face.loops[0])!.coedges) {
    const edge = maps.edges.get(maps.coedges.get(cid)!.edge)!, near = Math.max(tol, edge.tolerance);
    const { probes, length: edgeLen } = edgeProbesOf(edge, maps);
    // Reject trimmed interior edges at their midpoint first, then verify all 9 boundary stations.
    if (!nearBoundary(evInto, U, V, sides, probes[4], near)) return false;
    for (let i = 0; i < probes.length; i++) {
      if (i !== 4 && !nearBoundary(evInto, U, V, sides, probes[i], near)) return false;
    }
    length += edgeLen;
  }
  return Math.abs(length - perimeter) <= 1e-3 * perimeter;
}
const EDGE_SAMPLES = 64;
/** The length of a polyline of points (x, y, z each). */
function polylineLength(s: Float64Array): number {
  let out = 0;
  for (let i = 3; i < s.length; i += 3) out += Math.hypot(s[i] - s[i - 3], s[i + 1] - s[i - 2], s[i + 2] - s[i - 1]);
  return out;
}
const ISO_SAMPLES = 64;
const INV_PHI = (Math.sqrt(5) - 1) / 2;
const CGOLD = 1 - INV_PHI;
/** The point at fraction s along boundary side k of the domain into `out` (zero allocations). */
function sidePointInto(evInto: (u: number, v: number, out: Float64Array | number[]) => void, U: readonly number[], V: readonly number[], k: number, s: number, out: Float64Array): void {
  if (k < 2) evInto(U[k], V[0] + (V[1] - V[0]) * s, out);
  else evInto(U[0] + (U[1] - U[0]) * s, V[k - 2], out);
}
function sidePoint(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], k: number, s: number): Point {
  return k < 2 ? at(U[k], V[0] + (V[1] - V[0]) * s) : at(U[0] + (U[1] - U[0]) * s, V[k - 2]);
}
function sideDistance(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], k: number, s: number, p: Point): number {
  const q = sidePoint(at, U, V, k, s);
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
}
function nearBoundarySampled(
  at: (u: number, v: number) => Point,
  U: readonly number[], V: readonly number[], sides: readonly Float64Array[], p: Point, near: number,
): boolean {
  let side = 0, best = 0, bestD = Infinity;
  const px = p[0], py = p[1], pz = p[2];
  for (let k = 0; k < 4; k++) {
    const s = sides[k];
    for (let i = 0, o = 0; i <= ISO_SAMPLES; i++, o += 3) {
      const dx = s[o] - px, dy = s[o + 1] - py, dz = s[o + 2] - pz;
      if (Math.abs(dx) > bestD || Math.abs(dy) > bestD || Math.abs(dz) > bestD) continue;
      const d = Math.hypot(dx, dy, dz);
      if (d <= near) return true;
      if (d < bestD) { bestD = d; side = k; best = i; }
    }
  }
  if (bestD <= near) return true;
  let a = Math.max(0, best - 1) / ISO_SAMPLES, b = Math.min(ISO_SAMPLES, best + 1) / ISO_SAMPLES;
  let x1 = b - INV_PHI * (b - a), x2 = a + INV_PHI * (b - a);
  let f1 = sideDistance(at, U, V, side, x1, p), f2 = sideDistance(at, U, V, side, x2, p);
  for (let it = 0; it < 60 && b - a > 1e-15; it++) {
    if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - INV_PHI * (b - a); f1 = sideDistance(at, U, V, side, x1, p); }
    else { a = x1; x1 = x2; f1 = f2; x2 = a + INV_PHI * (b - a); f2 = sideDistance(at, U, V, side, x2, p); }
  }
  return Math.min(bestD, f1, f2) <= near;
}
/**
 * Whether p lies within `near` of the domain boundary's image: exact point-to-segment distance on linear sides,
 * else nearest cached sample refined by chord projection and guarded chord-secant / Brent minimization.
 * Also supports raw sampled `Float64Array[]` grids with exact golden-section refinement.
 * (A sample within `near` settles it: the search only lowers the distance. K13, D244.)
 */
export function nearBoundary(
  evInto: ((u: number, v: number, out: Float64Array | number[]) => void) | ((u: number, v: number) => Point),
  U: readonly number[], V: readonly number[], sides: readonly BoundarySide[] | readonly Float64Array[], p: Point, near: number,
): boolean {
  if (sides[0] instanceof Float64Array) {
    return nearBoundarySampled(evInto as (u: number, v: number) => Point, U, V, sides as readonly Float64Array[], p, near);
  }
  const ev = evInto as (u: number, v: number, out: Float64Array | number[]) => void;
  const bSides = sides as readonly BoundarySide[];
  let side = -1, best = 0, bestD = Infinity, bestD2 = Infinity;
  const near2 = near * near, px = p[0], py = p[1], pz = p[2];
  for (let k = 0; k < 4; k++) {
    const sd = bSides[k], s = sd.pts;
    // By the B-spline convex-hull property, any point outside the side's control-point box padded by `near` cannot be within `near`.
    if (px < sd.minX - near || px > sd.maxX + near || py < sd.minY - near || py > sd.maxY + near || pz < sd.minZ - near || pz > sd.maxZ + near) continue;
    if (sd.linear) {
      const ax = s[0], ay = s[1], az = s[2], dx = s[3] - ax, dy = s[4] - ay, dz = s[5] - az;
      const l2 = dx * dx + dy * dy + dz * dz;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2)) : 0;
      const ex = ax + dx * t - px, ey = ay + dy * t - py, ez = az + dz * t - pz;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 <= near2 && Math.hypot(ex, ey, ez) <= near) return true;
      continue;
    }
    for (let i = 0, o = 0; i <= ISO_SAMPLES; i++, o += 3) {
      const dx = s[o] - px, dy = s[o + 1] - py, dz = s[o + 2] - pz;
      // A norm cannot be smaller than a component. bestD is still above near, or an earlier sample returned.
      if (Math.abs(dx) > bestD || Math.abs(dy) > bestD || Math.abs(dz) > bestD) continue;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= near2 && Math.hypot(dx, dy, dz) <= near) return true;
      if (d2 < bestD2) {
        const d = Math.hypot(dx, dy, dz);
        if (d <= near) return true;
        if (d < bestD) { bestD = d; bestD2 = d2; side = k; best = i; }
      }
    }
  }
  if (bestD <= near) return true;
  if (side < 0) return false;
  // Try linear chord projection + 1 guarded 3D secant Gauss-Newton step on the adjacent sample chord(s) first:
  // converges smooth curved/helical boundary probes in 3 evals instead of 12-15 Brent iterations.
  const pts = bSides[side].pts;
  const i0 = Math.max(0, best - 1), i1 = Math.min(ISO_SAMPLES, best + 1);
  const aLim = i0 / ISO_SAMPLES, bLim = i1 / ISO_SAMPLES;
  for (let seg = i0; seg < i1; seg++) {
    const o0 = 3 * seg, o1 = o0 + 3;
    const ax = pts[o0], ay = pts[o0 + 1], az = pts[o0 + 2];
    const dx = pts[o1] - ax, dy = pts[o1 + 1] - ay, dz = pts[o1 + 2] - az;
    const l2 = dx * dx + dy * dy + dz * dz;
    if (l2 > 0) {
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2));
      if (t > 0 && t < 1) {
        const sProj = (seg + t) / ISO_SAMPLES;
        sidePointInto(ev, U, V, side, sProj, _sideTmp);
        const p0x = _sideTmp[0], p0y = _sideTmp[1], p0z = _sideTmp[2];
        const ex = p0x - px, ey = p0y - py, ez = p0z - pz;
        if (ex * ex + ey * ey + ez * ez <= near2 && Math.hypot(ex, ey, ez) <= near) return true;
        const hStep = sProj + 1e-6 <= bLim ? 1e-6 : -1e-6;
        sidePointInto(ev, U, V, side, sProj + hStep, _sideTmp2);
        const tx = _sideTmp2[0] - p0x, ty = _sideTmp2[1] - p0y, tz = _sideTmp2[2] - p0z;
        const tl2 = tx * tx + ty * ty + tz * tz;
        if (tl2 > 1e-300) {
          const sNext = Math.min(bLim, Math.max(aLim, sProj + hStep * (-(ex * tx + ey * ty + ez * tz)) / tl2));
          sidePointInto(ev, U, V, side, sNext, _sideTmp);
          const rx = _sideTmp[0] - px, ry = _sideTmp[1] - py, rz = _sideTmp[2] - pz;
          if (rx * rx + ry * ry + rz * rz <= near2 && Math.hypot(rx, ry, rz) <= near) return true;
        }
      }
    }
  }
  let a = i0 / ISO_SAMPLES, b = i1 / ISO_SAMPLES;
  const span = b - a;
  const m1 = b - span * INV_PHI, m2 = a + span * INV_PHI;
  sidePointInto(ev, U, V, side, m1, _sideTmp);
  const x1 = _sideTmp[0], y1 = _sideTmp[1], z1 = _sideTmp[2];
  const f1 = (x1 - px) * (x1 - px) + (y1 - py) * (y1 - py) + (z1 - pz) * (z1 - pz);
  if (f1 <= near2 && Math.hypot(x1 - px, y1 - py, z1 - pz) <= near) return true;
  sidePointInto(ev, U, V, side, m2, _sideTmp);
  const x2 = _sideTmp[0], y2 = _sideTmp[1], z2 = _sideTmp[2];
  const f2 = (x2 - px) * (x2 - px) + (y2 - py) * (y2 - py) + (z2 - pz) * (z2 - pz);
  if (f2 <= near2 && Math.hypot(x2 - px, y2 - py, z2 - pz) <= near) return true;
  let x: number, w: number, v: number;
  let xx: number, xy: number, xz: number, wx: number, wy: number, wz: number;
  let fx: number, fw: number, fv: number;
  if (f1 < f2) {
    b = m2; x = m1; xx = x1; xy = y1; xz = z1; fx = f1; w = m2; wx = x2; wy = y2; wz = z2; fw = f2; v = m2; fv = f2;
  } else {
    a = m1; x = m2; xx = x2; xy = y2; xz = z2; fx = f2; w = m1; wx = x1; wy = y1; wz = z1; fw = f1; v = m1; fv = f1;
  }
  const tol1 = 1e-14 * span + 1e-16, tol2 = 2 * tol1;
  let d = 0, e = 0;
  for (let it = 0; it < 60 && b - a > 1e-15; it++) {
    const xm = 0.5 * (a + b);
    if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) break;
    let useGolden = true, u = xm;
    // Priority 1: guarded 3D chord-secant Gauss–Newton step.
    if (w !== x && fx > 0 && Math.abs(w - x) <= 0.1 * span) {
      const cx = wx - xx, cy = wy - xy, cz = wz - xz, l2 = cx * cx + cy * cy + cz * cz, du = w - x;
      if (l2 > 1e-300) {
        const dgn = du * ((px - xx) * cx + (py - xy) * cy + (pz - xz) * cz) / l2;
        const ugn = x + dgn;
        if (ugn > a + tol1 && ugn < b - tol1 && (e === 0 || Math.abs(dgn) < 0.5 * Math.abs(e))) {
          e = d; d = dgn;
          u = Math.abs(d) >= tol1 ? ugn : x + (d >= 0 ? tol1 : -tol1);
          useGolden = false;
        }
      }
    }
    // Priority 2: Brent parabolic interpolation.
    if (useGolden && Math.abs(e) > tol1) {
      const r = (x - w) * (fx - fv);
      let qq = (x - v) * (fx - fw);
      let pp = (x - v) * qq - (x - w) * r;
      qq = 2 * (qq - r);
      if (qq > 0) pp = -pp; else qq = -qq;
      const etemp = e;
      e = d;
      if (Math.abs(pp) < Math.abs(0.5 * qq * etemp) && pp > qq * (a - x) && pp < qq * (b - x)) {
        d = pp / qq;
        const up = x + d;
        if (up - a < tol2 || b - up < tol2) d = x < xm ? tol1 : -tol1;
        u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
        useGolden = false;
      }
    }
    // Priority 3: golden-section bracket step.
    if (useGolden) {
      e = x >= xm ? a - x : b - x;
      d = CGOLD * e;
      u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
    }
    if (u <= a || u >= b) u = xm;
    sidePointInto(ev, U, V, side, u, _sideTmp);
    const ux = _sideTmp[0], uy = _sideTmp[1], uz = _sideTmp[2];
    const ex = ux - px, ey = uy - py, ez = uz - pz;
    const fu = ex * ex + ey * ey + ez * ez;
    if (fu <= near2 && Math.hypot(ex, ey, ez) <= near) return true;
    if (fu <= fx) {
      if (u >= x) a = x; else b = x;
      v = w; fv = fw;
      w = x; fw = fx; wx = xx; wy = xy; wz = xz;
      x = u; fx = fu; xx = ux; xy = uy; xz = uz;
    } else {
      if (u < x) a = u; else b = u;
      if (fu <= fw || w === x) {
        v = w; fv = fw;
        w = u; fw = fu; wx = ux; wy = uy; wz = uz;
      } else if (fu <= fv || v === x || v === w) {
        v = u; fv = fu;
      }
    }
  }
  return Math.hypot(xx - px, xy - py, xz - pz) <= near;
}
/**
 * A whole patch's ten integrals, added to I: tensor Gauss–Legendre on each knot span, n points a direction
 * from the integrand's degree (field cubic in the point, the point degree p, its Jacobian 2p − 1: n = ⌈5p/2⌉,
 * eight more for rational patches, whose cubic moments need more points than volume),
 * the outward normal ±∂S/∂u × ∂S/∂v by the face's sense.
 */
