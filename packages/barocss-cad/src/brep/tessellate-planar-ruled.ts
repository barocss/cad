import { type Brep, type BrepCoedge, brepGeometry } from './brep-core.js';
import { surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import type { Point, Surface, XY } from '../types.js';
import { cross, sub, unit, dist, dotSub, clamp, len, triCross, add, clone3 } from '../core/vec3.js';
import { type Triangle } from './brep-planar-boundary.js';
import { triangulatePolygon, type EarCost } from './polygon-triangulate.js';
import { isLine, type NativeMeshPreparationGuard } from './tessellate-edges.js';

/**
 * Triangulates a polygon with holes (outer counter-clockwise, holes clockwise); returns index triples.
 * Weakly simple input is accepted: rings may touch at shared points (a hole touching the boundary is
 * bridged there with no new edge), and zero-width spikes (curves tangent at a point, sampled as
 * overlapping chords) are cut off as degenerate triangles, so every boundary segment stays in the
 * mesh. Orientation tests use a tolerance relative to the polygon's size.
 */
export function triangulatePolygonWithHoles(outer: readonly XY[], holes: readonly (readonly XY[])[], earCost?: EarCost, capacity?: NativeMeshPreparationGuard, owner = ''): Triangle[] {
  const triangles = triangulatePolygon(outer, holes, earCost, false, capacity, owner);
  if (!triangles) brepGeometry('Planar face could not be triangulated');
  return triangles;
}

/** A flat bilinear patch's frame (its normal along ∂S/∂u × ∂S/∂v), or null when the surface is not one. */
export function planar(surface: Surface): { origin: Point; normal: Point; e1: Point; e2: Point } | null {
  if (surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2 || surface.controlPoints[0].length !== 2) return null;
  const [[p00, p01], [p10, p11]] = surface.controlPoints, u = sub(p10, p00), v = sub(p01, p00), n = cross(u, v);
  const corner = sub(p11, add(p10, v));
  if (Math.hypot(...corner) > 1e-9 * Math.max(1, Math.hypot(...u), Math.hypot(...v)) || Math.hypot(...n) === 0) return null;
  const e1 = unit(u), normal = unit(n); return { origin: p00, normal, e1, e2: cross(normal, e1) };
}


/** All control points in one plane. */
export function flat(S: Surface): boolean {
  const P = S.controlPoints.flat(), o = P[0], size = Math.max(1, ...P.map(p => Math.hypot(...sub(p, o))));
  let n: Point = [0, 0, 0];
  for (let i = 1; i < P.length && Math.hypot(...n) < 1e-9 * size * size; i++) for (let j = i + 1; j < P.length; j++) { const c = triCross(o, P[i], P[j]); if (Math.hypot(...c) > Math.hypot(...n)) n = c; }
  const l = Math.hypot(...n);
  return l > 0 && P.every(p => Math.abs(dotSub(p, o, n)) / l <= 1e-9 * size);
}


/**
 * A surface's four boundary iso-lines (v = v0, v = v1, u = u0, u = u1), points projected onto them, and
 * for rails on opposite ones (a ruled patch's) each rail point's share of the way along them, with the
 * surface between paired points.
 */
// A surface's ruled frame, made once per surface object (a face's tessellation asks for it more than once).
const ruledFrames = new WeakMap<Surface, ReturnType<typeof makeRuledFrame>>();
export function ruledFrame(S: Surface) {
  let f = ruledFrames.get(S); if (!f) ruledFrames.set(S, f = makeRuledFrame(S));
  return f;
}
const INV_PHI = (Math.sqrt(5) - 1) / 2;
const INV_PHI2 = 1 - INV_PHI;
// Reusable module-private scratch buffers for non-reentrant hot loops (newtonUV, invert, normalAt, ruledFrame).
const _p0 = new Float64Array(3);
const _pa = new Float64Array(3);
const _pb = new Float64Array(3);
const _n0 = new Float64Array(3);
const _n1 = new Float64Array(3);
const _rfTmp = new Float64Array(3);


function makeRuledFrame(S: Surface) {
  const atInto = surfaceEvaluatorInto(S), d = surfaceDomain(S);
  let size = 1;
  for (const row of S.controlPoints) for (const p of row) { const l = len(p); if (l > size) size = l; }
  const tol = 1e-7 * size;
  const isos = [{ along: d.u, fix: d.v[0] }, { along: d.u, fix: d.v[1] }, { along: d.v, fix: d.u[0] }, { along: d.v, fix: d.u[1] }];
  const point = (i: number, t: number): Point => {
    if (i < 2) atInto(t, isos[i].fix, _rfTmp); else atInto(isos[i].fix, t, _rfTmp);
    return clone3(_rfTmp);
  };
  const dist2 = (i: number, t: number, px: number, py: number, pz: number): number => {
    if (i < 2) atInto(t, isos[i].fix, _rfTmp); else atInto(isos[i].fix, t, _rfTmp);
    const dx = _rfTmp[0] - px, dy = _rfTmp[1] - py, dz = _rfTmp[2] - pz;
    return dx * dx + dy * dy + dz * dz;
  };
  // Exact straight-segment fast path for degree-1 non-rational boundary isos (e.g., cylinder/cone/thread rulings).
  const nu = S.controlPoints.length, nv = S.controlPoints[0].length;
  const linearIso: ({ t0: number; dt: number; ax: number; ay: number; az: number; abx: number; aby: number; abz: number; ab2: number } | null)[] = [null, null, null, null];
  const makeLinear = (t0: number, t1: number, A: Point, B: Point) => {
    const abx = B[0] - A[0], aby = B[1] - A[1], abz = B[2] - A[2];
    return { t0, dt: t1 - t0, ax: A[0], ay: A[1], az: A[2], abx, aby, abz, ab2: abx * abx + aby * aby + abz * abz };
  };
  if (S.degreeU === 1 && nu === 2) {
    if (S.weights[0][0] === S.weights[1][0]) linearIso[0] = makeLinear(d.u[0], d.u[1], S.controlPoints[0][0], S.controlPoints[1][0]);
    if (S.weights[0][nv - 1] === S.weights[1][nv - 1]) linearIso[1] = makeLinear(d.u[0], d.u[1], S.controlPoints[0][nv - 1], S.controlPoints[1][nv - 1]);
  }
  if (S.degreeV === 1 && nv === 2) {
    if (S.weights[0][0] === S.weights[0][1]) linearIso[2] = makeLinear(d.v[0], d.v[1], S.controlPoints[0][0], S.controlPoints[0][1]);
    if (S.weights[nu - 1][0] === S.weights[nu - 1][1]) linearIso[3] = makeLinear(d.v[0], d.v[1], S.controlPoints[nu - 1][0], S.controlPoints[nu - 1][1]);
  }
  // Each curved iso-line's coarse samples (and max chord step), worked out once per iso-line.
  const N = 64, coarse: (Float64Array | null)[] = [null, null, null, null], maxSteps = [0, 0, 0, 0];
  const samplesOf = (i: number) => {
    let c = coarse[i];
    if (!c) {
      const [t0, t1] = isos[i].along, fix = isos[i].fix;
      c = new Float64Array((N + 1) * 4);
      let ms = 0;
      for (let k = 0; k <= N; k++) {
        const t = t0 + (t1 - t0) * k / N;
        if (i < 2) atInto(t, fix, _rfTmp); else atInto(fix, t, _rfTmp);
        const o = k * 4;
        c[o] = t; c[o + 1] = _rfTmp[0]; c[o + 2] = _rfTmp[1]; c[o + 3] = _rfTmp[2];
        if (k > 0) {
          const step = Math.hypot(_rfTmp[0] - c[o - 3], _rfTmp[1] - c[o - 2], _rfTmp[2] - c[o - 1]);
          if (step > ms) ms = step;
        }
      }
      coarse[i] = c;
      maxSteps[i] = ms;
    }
    return c;
  };
  const project = (i: number, p: Point, rejectDist?: number): [number, number] => {
    const px = p[0], py = p[1], pz = p[2];
    const lin = linearIso[i];
    if (lin) {
      const rx = px - lin.ax, ry = py - lin.ay, rz = pz - lin.az;
      const s = lin.ab2 > 0 ? clamp((rx * lin.abx + ry * lin.aby + rz * lin.abz) / lin.ab2, 0, 1) : 0;
      const dx = rx - s * lin.abx, dy = ry - s * lin.aby, dz = rz - s * lin.abz;
      return [lin.t0 + lin.dt * s, Math.sqrt(dx * dx + dy * dy + dz * dz)];
    }
    const [t0, t1] = isos[i].along;
    const c = samplesOf(i);
    let bestO = 0, bestD2 = Infinity;
    for (let o = 0; o < c.length; o += 4) {
      const dx = c[o + 1] - px, dy = c[o + 2] - py, dz = c[o + 3] - pz;
      const e2 = dx * dx + dy * dy + dz * dz;
      if (e2 < bestD2) { bestD2 = e2; bestO = o; }
    }
    const best = c[bestO];
    if (bestD2 === 0) return [best, 0];
    if (rejectDist !== undefined) {
      const bound = rejectDist + maxSteps[i] * 2;
      if (bestD2 > bound * bound) return [best, Math.sqrt(bestD2)];
    }
    // Guarded Brent's method seeded from adjacent-chord projection over [lo, hi].
    const dt = (t1 - t0) / N;
    let a = Math.max(t0, best - dt), b = Math.min(t1, best + dt);
    let x = best, fx = bestD2;
    const tryChord = (o0: number, o1: number) => {
      const ax = c[o0 + 1], ay = c[o0 + 2], az = c[o0 + 3];
      const bx = c[o1 + 1] - ax, by = c[o1 + 2] - ay, bz = c[o1 + 3] - az;
      const l2 = bx * bx + by * by + bz * bz;
      if (!(l2 > 0)) return;
      const s = clamp(((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / l2, 0, 1);
      const tc = c[o0] + (c[o1] - c[o0]) * s;
      if (tc > a && tc < b && tc !== x) {
        const fc = dist2(i, tc, px, py, pz);
        if (fc < fx) { x = tc; fx = fc; }
      }
    };
    if (bestO > 0) tryChord(bestO - 4, bestO);
    if (bestO + 4 < c.length) tryChord(bestO, bestO + 4);
    let w = x, v = x, fw = fx, fv = fx;
    let dStep = 0, eStep = 0;
    const absTol = 1e-13 * (t1 - t0);
    for (let it = 0; it < 60; it++) {
      const xm = 0.5 * (a + b);
      const tol1 = 1e-12 * Math.abs(x) + absTol;
      const tol2 = 2 * tol1;
      if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) break;
      let u = 0, useGolden = true;
      if (Math.abs(eStep) > tol1) {
        const r = (x - w) * (fx - fv);
        let q = (x - v) * (fx - fw);
        let pNum = (x - v) * q - (x - w) * r;
        q = 2 * (q - r);
        if (q > 0) pNum = -pNum; else q = -q;
        const etemp = eStep;
        eStep = dStep;
        if (Math.abs(pNum) < Math.abs(0.5 * q * etemp) && pNum > q * (a - x) && pNum < q * (b - x)) {
          dStep = pNum / q;
          u = x + dStep;
          if (u - a < tol2 || b - u < tol2) dStep = x < xm ? tol1 : -tol1;
          useGolden = false;
        }
      }
      if (useGolden) {
        eStep = x >= xm ? a - x : b - x;
        dStep = INV_PHI2 * eStep;
      }
      u = Math.abs(dStep) >= tol1 ? x + dStep : x + (dStep >= 0 ? tol1 : -tol1);
      const fu = dist2(i, u, px, py, pz);
      if (fu <= fx) {
        if (u >= x) a = x; else b = x;
        v = w; fv = fw; w = x; fw = fx; x = u; fx = fu;
      } else {
        if (u < x) a = u; else b = u;
        if (fu <= fw || w === x) { v = w; fv = fw; w = u; fw = fu; }
        else if (fu <= fv || v === x || v === w) { v = u; fv = fu; }
      }
    }
    return [x, Math.sqrt(fx)];
  };
  const isoOf = (R: readonly Point[]) => isos.findIndex((_, i) => [R[0], R[R.length >> 1], R[R.length - 1]].every(p => project(i, p, tol)[1] <= tol));
  const across = (A: readonly Point[], B: readonly Point[]) => {
    const ia = isoOf(A), ib = isoOf(B);
    if (ia < 0 || ib < 0 || (ia >> 1) !== (ib >> 1) || ia === ib) return null;
    const ta = A.map(p => project(ia, p)[0]), tb = B.map(p => project(ib, p)[0]), sa = ta[ta.length - 1] - ta[0], sb = tb[tb.length - 1] - tb[0];
    if (sa === 0 || sb === 0) return null;
    return { ia, ib, ta, tb, fixA: isos[ia].fix, fixB: isos[ib].fix, a: ta.map(x => (x - ta[0]) / sa), b: tb.map(x => (x - tb[0]) / sb) };
  };
  /** The surface a share `f` of the way from rail A's k-th point to rail B's (paired at one parameter). */
  const between = (x: NonNullable<ReturnType<typeof across>>, k: number, f: number): Point => {
    const fix = isos[x.ia].fix + (isos[x.ib].fix - isos[x.ia].fix) * f;
    if (x.ia < 2) atInto(x.ta[k], fix, _rfTmp); else atInto(fix, x.ta[k], _rfTmp);
    return clone3(_rfTmp);
  };
  /** The normal turns along the rulings (the v-lines): not a plane, cylinder or cone (not developable). */
  /** How far (radians) the normal turns along a ruling, the most over nine of them (0: not twisted). */
  const twist = () => {
    const hu = 1e-6 * (d.u[1] - d.u[0]), vSpan = d.v[1] - d.v[0], vMid = (d.v[0] + d.v[1]) / 2;
    const normalInto = (u: number, v: number, out: Float64Array) => {
      const hv = 1e-6 * vSpan * (v > vMid ? -1 : 1);
      atInto(u + hu, v, _pa);
      atInto(u, v, _p0);
      atInto(u, v + hv, _pb);
      const ux = _pa[0] - _p0[0], uy = _pa[1] - _p0[1], uz = _pa[2] - _p0[2];
      const vx = _pb[0] - _p0[0], vy = _pb[1] - _p0[1], vz = _pb[2] - _p0[2];
      const s = hv < 0 ? -1 : 1;
      const nx = (uy * vz - uz * vy) * s, ny = (uz * vx - ux * vz) * s, nz = (ux * vy - uy * vx) * s;
      const l = Math.hypot(nx, ny, nz) || 1;
      out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
    };
    let most = 0;
    for (let k = 0; k <= 8; k++) {
      const u = d.u[0] + (d.u[1] - d.u[0]) * (0.05 + 0.9 * k / 8);
      normalInto(u, d.v[0], _n0);
      normalInto(u, d.v[1], _n1);
      const gap = dist(_n0, _n1);
      if (gap > most) most = gap;
    }
    return most > 1e-4 ? 2 * Math.asin(Math.min(1, most / 2)) : 0;
  };
  return { isoOf, project, point, across, between, twist };
}

/** True when a curve is straight (degree-1 segment OR degree>1 NURBS whose control points are collinear, #6018). */
function isStraightRailSide(curve: Brep['edges'][number]['curve']): boolean {
  if (isLine(curve)) return true;
  const cps = curve.controlPoints;
  if (cps.length < 2) return false;
  const p0 = cps[0], p1 = cps[cps.length - 1];
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const l2 = dx * dx + dy * dy + dz * dz;
  if (!(l2 > 1e-18)) return false;
  const tolSq = 1e-10 * l2 * l2;
  let prevProj = 0;
  for (let k = 1; k < cps.length - 1; k++) {
    const vx = cps[k][0] - p0[0], vy = cps[k][1] - p0[1], vz = cps[k][2] - p0[2];
    const cx = vy * dz - vz * dy, cy = vz * dx - vx * dz, cz = vx * dy - vy * dx;
    if (cx * cx + cy * cy + cz * cz > tolSq) return false;
    const proj = vx * dx + vy * dy + vz * dz;
    if (proj < prevProj - 1e-9 * l2 || proj > l2 + 1e-9 * l2) return false;
    prevProj = proj;
  }
  return true;
}

/** True when every edge in a straight side chain between two rails lies on one common line. */
function isCollinearSideChain(
  sides: readonly BrepCoedge[],
  edges: Map<string, Brep['edges'][number]>,
  from: number,
  to: number,
): boolean {
  const count = sides.length;
  const pts: Point[] = [];
  for (let i = (from + 1) % count; i !== to; i = (i + 1) % count) {
    const c = sides[i], cps = edges.get(c.edge)!.curve.controlPoints;
    const a = c.sense === 'forward' ? cps[0] : cps[cps.length - 1];
    const b = c.sense === 'forward' ? cps[cps.length - 1] : cps[0];
    if (!pts.length) pts.push(a);
    pts.push(b);
  }
  if (pts.length <= 2) return true;
  const p0 = pts[0], p1 = pts[pts.length - 1];
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const l2 = dx * dx + dy * dy + dz * dz;
  if (!(l2 > 1e-18)) return false;
  const tolSq = 1e-8 * l2 * l2;
  for (let k = 1; k < pts.length - 1; k++) {
    const vx = pts[k][0] - p0[0], vy = pts[k][1] - p0[1], vz = pts[k][2] - p0[2];
    const cx = vy * dz - vz * dy, cy = vz * dx - vx * dz, cz = vx * dy - vy * dx;
    if (cx * cx + cy * cy + cz * cz > tolSq) return false;
  }
  return true;
}

/** Two rails facing each other with straight sides between them (each one line or a chain of lines). */
export function railsOf(face: Brep['faces'][number], loops: Map<string, Brep['loops'][number]>, coedges: Map<string, BrepCoedge>, edges: Map<string, Brep['edges'][number]>): [number, number] | undefined {
  const outerId = face.loops.find(l => loops.get(l)!.kind === 'outer')!, inner = face.loops.length - 1;
  const sides = loops.get(outerId)!.coedges.map(id => coedges.get(id)!), count = sides.length;
  const line = sides.map(c => isLine(edges.get(c.edge)!.curve));
  if (inner === 0 && count === 4) { const i = [0, 1].find(i => line[i + 1] && line[(i + 3) % 4]); if (i !== undefined) return [i, i + 2]; }
  else if (inner === 0 && count > 4) { const curved = sides.flatMap((_, i) => line[i] ? [] : [i]); if (curved.length === 2) return [curved[0], curved[1]]; }
  // Fallback (#6018): recognize collinear degree->1 NURBS straight rulings on ruled surfaces (degree 1 in U or V).
  if (inner === 0 && count >= 4 && face.surface.kind === 'surface' && (face.surface.degreeU === 1 || face.surface.degreeV === 1)) {
    const straight = sides.map((c, idx) => line[idx] || isStraightRailSide(edges.get(c.edge)!.curve));
    if (count === 4) {
      const i = [0, 1].find(i => straight[i + 1] && straight[(i + 3) % 4]);
      if (i !== undefined) return [i, i + 2];
    } else {
      const curved = sides.flatMap((_, i) => straight[i] ? [] : [i]);
      if (curved.length === 2 && isCollinearSideChain(sides, edges, curved[0], curved[1]) && isCollinearSideChain(sides, edges, curved[1], curved[0])) {
        return [curved[0], curved[1]];
      }
    }
  }
  return undefined;
}


/**
 * Eliminates near-zero-area collinear boundary sliver triangles `(u, mid, v)` produced by ear clipping
 * on subdivided straight edges (e.g. at large coordinate offsets like `[9900, 9900, 9900]`) by flipping
 * the shared interior diagonal `(v -> u)` with the adjacent triangle `(u, v, d)` into `(u, mid, d)` and
 * `(mid, v, d)`, preserving exact CCW winding and every boundary edge (#4432).
 */
export function eliminatePlanarCollinearSlivers(pts: readonly XY[], tris: [number, number, number][]): void {
  if (tris.length < 2) return;
  const orient = (a: number, b: number, c: number): number => {
    const pa = pts[a], pb = pts[b], pc = pts[c];
    return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
  };
  const dist2 = (a: number, b: number): number => {
    const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1];
    return dx * dx + dy * dy;
  };

  const stride = Math.max(1, pts.length);
  let dirEdgeToTri: Map<number, number> | null = null;
  const ensureEdgeMap = (): Map<number, number> => {
    if (dirEdgeToTri) return dirEdgeToTri;
    const m = new Map<number, number>();
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      m.set(a * stride + b, t);
      m.set(b * stride + c, t);
      m.set(c * stride + a, t);
    }
    dirEdgeToTri = m;
    return m;
  };
  const applyFlip = (m: Map<number, number>, t: number, adjIdx: number, u: number, mid: number, v: number, d: number): void => {
    const [a0, b0, c0] = tris[t];
    const [a1, b1, c1] = tris[adjIdx];
    if (m.get(a0 * stride + b0) === t) m.delete(a0 * stride + b0);
    if (m.get(b0 * stride + c0) === t) m.delete(b0 * stride + c0);
    if (m.get(c0 * stride + a0) === t) m.delete(c0 * stride + a0);
    if (m.get(a1 * stride + b1) === adjIdx) m.delete(a1 * stride + b1);
    if (m.get(b1 * stride + c1) === adjIdx) m.delete(b1 * stride + c1);
    if (m.get(c1 * stride + a1) === adjIdx) m.delete(c1 * stride + a1);
    tris[t] = [u, mid, d];
    tris[adjIdx] = [mid, v, d];
    m.set(u * stride + mid, t);
    m.set(mid * stride + d, t);
    m.set(d * stride + u, t);
    m.set(mid * stride + v, adjIdx);
    m.set(v * stride + d, adjIdx);
    m.set(d * stride + mid, adjIdx);
  };

  const maxPasses = Math.min(tris.length, 64);
  for (let pass = 0; pass < maxPasses; pass++) {
    let flipped = false;
    for (let t = 0; t < tris.length; t++) {
      const tri = tris[t];
      const [a, b, c] = tri;
      const dAB = dist2(a, b), dBC = dist2(b, c), dCA = dist2(c, a);
      const maxD2 = Math.max(dAB, dBC, dCA);
      if (!(maxD2 > 1e-24)) continue;
      const a2 = Math.abs(orient(a, b, c));
      // Altitude / base < 1e-5 => collinear boundary sliver
      if (a2 > 1e-5 * maxD2) continue;

      const edgeMap = ensureEdgeMap();

      // Rotate so the longest edge is `v -> u` and `mid` is the collinear vertex between `u` and `v`.
      let u: number, mid: number, v: number;
      if (dCA >= dAB && dCA >= dBC) { u = a; mid = b; v = c; }
      else if (dAB >= dBC) { u = b; mid = c; v = a; }
      else { u = c; mid = a; v = b; }

      // Look for adjacent triangle sharing opposite directed edge `u -> v` (i.e. `[u, v, d]`).
      const adjIdx = edgeMap.get(u * stride + v);
      if (adjIdx === undefined || adjIdx === t) continue;
      const adj = tris[adjIdx];
      let d = -1;
      if (adj[0] === u && adj[1] === v) d = adj[2];
      else if (adj[1] === u && adj[2] === v) d = adj[0];
      else if (adj[2] === u && adj[0] === v) d = adj[1];
      if (d < 0 || d === mid) continue;

      const o1 = orient(u, mid, d);
      const o2 = orient(mid, v, d);
      const oAdj = orient(u, v, d);
      // Preserve sign of the non-degenerate neighbor and ensure both new triangles are strictly non-degenerate.
      if (oAdj > 0 && o1 > a2 && o2 > a2 && o1 > 1e-5 * Math.max(dist2(u, mid), dist2(mid, d), dist2(d, u)) * 0.01 && o2 > 1e-5 * Math.max(dist2(mid, v), dist2(v, d), dist2(d, mid)) * 0.01) {
        applyFlip(edgeMap, t, adjIdx, u, mid, v, d);
        flipped = true;
        break;
      }
      if (oAdj < 0 && -o1 > a2 && -o2 > a2 && -o1 > 1e-7 * maxD2 && -o2 > 1e-7 * maxD2) {
        applyFlip(edgeMap, t, adjIdx, u, mid, v, d);
        flipped = true;
        break;
      }
    }
    if (!flipped) break;
  }
}
