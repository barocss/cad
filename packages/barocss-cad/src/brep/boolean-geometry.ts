// Shared tolerances, types, 2D/3D curve & surface mapping utilities, face extraction, and source tracing for analytic booleans.
import { resolveCollapseTolerance, indexFieldById, appendToMapArray } from '../core/kernel-ssot-utils.js';
import { type BrepFace, type Brep, BrepError, nurbsOf as surfaceOfFace, isLineCurve, brepGeometry, isNurbsFace, isForward } from './brep-core.js';
import { cachedBrepEntityMaps, getPreindexedBrepTopology, type PreindexedBrepTopology } from './brep-types-internal.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { nativeRulingMatches } from './native-chart-boundary.js';
import type { BooleanStrategyFaceSource } from './boolean-strategies.js';
import { circleOf } from './brep-tessellate.js';
import { type CurveSegment2, type XY, type CurveEval2, segAt as segAtAny, type CurveRegion2 } from './curved-arrangement.js';
import { baseName } from './polyhedral-boolean.js';
import { curveDomain, evaluateCurve, curveEvaluator } from '../core/math.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { booleanTolerancesFromBase, linearToleranceMM, geometryScaleMM } from '../numeric-policy.js';
import { scale, cross, unit, sub, dot, len, dist, addScaled, subScaled, dotSub, dist2, clamp, dir3, neg, midpoint3, lenSq, clone3, lineSeg2 } from '../core/vec3.js';
import { Bvh3, hashCell3 } from '../core/bvh.js';
import type { Curve, Surface } from '../types.js';
import { minAt, maxAt } from '../core/extent.js';
import { type FaceGeometry, readFaceGeometry, type P3, type Curve3, type Surf, nurbsParam, to2, to2XYZInto, arcAt, type Plane, type Nurbs, to3, type GFace, surfaceOf, paramAt, TWO_PI } from './analytic-surface.js';

export function faceGeometry(face: BrepFace, scaleMM = 1): FaceGeometry { return readFaceGeometry(face, scaleMM); }
const _baseNameCache = /* @__PURE__ */ new Map<string, string>();
function cachedBaseName(name: string): string {
  const hash = name.lastIndexOf('#');
  if (hash <= 0) return name;
  let hit = _baseNameCache.get(name);
  if (hit !== undefined) return hit;
  hit = baseName(name);
  if (_baseNameCache.size >= 4096) _baseNameCache.clear();
  _baseNameCache.set(name, hit);
  return hit;
}
export type AnalyticBooleanOperation = 'union' | 'intersection' | 'difference';

// Fractions along a curve where it is checked (sample points, fixed).
export const AT_QUARTERS: readonly number[] = [0, 0.25, 0.5, 0.75, 1], AT_FIFTHS: readonly number[] = [0, 0.2, 0.4, 0.6, 0.8, 1], AT_TENTHS: readonly number[] = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
export const INNER_QUARTERS: readonly number[] = [0.25, 0.5, 0.75], INNER_3: readonly number[] = [0.2, 0.5, 0.8], INNER_TENTHS: readonly number[] = [0.1, 0.3, 0.5, 0.7, 0.9], NEAR_ENDS_3: readonly number[] = [0.1, 0.5, 0.9];
export const ZERO3: P3 = [0, 0, 0];
const _rateD1 = new Float64Array(9);
export const _to2P3 = new Float64Array(3);
/** Provenance for marched chainCurve B-splines so strict edgeFitTolerance can verify coalescing error. */
export const marchedCurveMeta = new WeakMap<Curve, { readonly maxErr: number; readonly rawAt: (t: number) => P3; readonly rawT0: number; readonly rawT1: number }>();
const _GL3_X = [0.11270166537925831, 0.5, 0.8872983346207417];
const _GL3_W = [0.2777777777777778, 0.4444444444444444, 0.2777777777777778];
const _GL8_X = [0.019855071751231884, 0.10166676129318664, 0.2372337950418355, 0.4082826787521751, 0.591717321247825, 0.7627662049581645, 0.8983332387068134, 0.9801449282487681];
const _GL8_W = [0.05061426814518813, 0.11119051722668723, 0.15685332293894363, 0.18134189168918097, 0.18134189168918097, 0.15685332293894363, 0.11119051722668723, 0.05061426814518813];
/** Exact adaptive knot-span Green's area ½∮(u v' − v u') dt for a 3D B-spline curve mapped onto a cylinder domain (away from ±π seam). */
function makeCylinderCurveArea(cyl: Extract<Surf, { kind: 'cylinder' }>, src: Curve): ((tA: number, tB: number) => number | undefined) {
  const [dom0, dom1] = curveDomain(src);
  const K = src.knots;
  const cx = cyl.c[0], cy = cyl.c[1], cz = cyl.c[2];
  const ax = cyl.a[0], ay = cyl.a[1], az = cyl.a[2];
  const e1x = cyl.e1[0], e1y = cyl.e1[1], e1z = cyl.e1[2];
  const e2x = cyl.e2[0], e2y = cyl.e2[1], e2z = cyl.e2[2];
  const sr = cyl.s * cyl.r, r = cyl.r, ref = cyl.ref;
  const maxStepU = Math.PI * r * 0.5;
  let d1: ReturnType<typeof curveD1Evaluator> | null = null;
  let evPos: ((t: number) => P3) | null = null;
  const uAt = (t: number): number => {
    const point = evPos!(t);
    const rx = point[0] - cx, ry = point[1] - cy, rz = point[2] - cz;
    const px = rx * e1x + ry * e1y + rz * e1z;
    const py = rx * e2x + ry * e2y + rz * e2z;
    if (!(px * px + py * py > 1e-24)) return NaN;
    let th = Math.atan2(py, px) - ref;
    th -= Math.round(th / TWO_PI) * TWO_PI;
    return sr * (ref + th);
  };
  const panelGL8 = (a: number, b: number): number => {
    const dt = b - a;
    if (!(dt > 0)) return 0;
    let acc = 0, prevU = uAt(a);
    if (!Number.isFinite(prevU)) return NaN;
    for (let gi = 0; gi < 8; gi++) {
      const { point, derivative } = d1!(a + dt * _GL8_X[gi]);
      const rx = point[0] - cx, ry = point[1] - cy, rz = point[2] - cz;
      const px = rx * e1x + ry * e1y + rz * e1z;
      const py = rx * e2x + ry * e2y + rz * e2z;
      const rho2 = px * px + py * py;
      if (!(rho2 > 1e-24)) return NaN;
      let th = Math.atan2(py, px) - ref;
      th -= Math.round(th / TWO_PI) * TWO_PI;
      const u = sr * (ref + th);
      if (Math.abs(u - prevU) > maxStepU) return NaN;
      prevU = u;
      const v = rx * ax + ry * ay + rz * az;
      const dpx = derivative[0] * e1x + derivative[1] * e1y + derivative[2] * e1z;
      const dpy = derivative[0] * e2x + derivative[1] * e2y + derivative[2] * e2z;
      const du = sr * (px * dpy - py * dpx) / rho2;
      const dv = derivative[0] * ax + derivative[1] * ay + derivative[2] * az;
      acc += 0.5 * (u * dv - v * du) * dt * _GL8_W[gi];
    }
    const endU = uAt(b);
    if (!Number.isFinite(endU) || Math.abs(endU - prevU) > maxStepU) return NaN;
    return acc;
  };
  const adaptPanel = (a: number, b: number, whole: number, depth: number): number => {
    if (!Number.isFinite(whole)) return NaN;
    const mid = 0.5 * (a + b);
    const left = panelGL8(a, mid);
    if (!Number.isFinite(left)) return NaN;
    const right = panelGL8(mid, b);
    if (!Number.isFinite(right)) return NaN;
    const combined = left + right;
    if (Math.abs(combined - whole) <= 1e-11 * (1 + Math.abs(combined))) return combined;
    if (depth >= 8) return NaN;
    const lRes = adaptPanel(a, mid, left, depth + 1);
    if (!Number.isFinite(lRes)) return NaN;
    const rRes = adaptPanel(mid, b, right, depth + 1);
    return Number.isFinite(rRes) ? lRes + rRes : NaN;
  };
  return (tA: number, tB: number): number | undefined => {
    if (tA === tB) return 0;
    const sign = tB > tA ? 1 : -1;
    const lo = Math.min(tA, tB), hi = Math.max(tA, tB);
    if (lo < dom0 - 1e-12 || hi > dom1 + 1e-12) return undefined;
    if (!d1) { d1 = curveD1Evaluator(src); evPos = curveEvaluator(src); }
    let sum = 0;
    let prev = lo;
    for (let i = 0; i <= K.length; i++) {
      const next = i < K.length ? K[i] : hi;
      if (next <= prev + 1e-14) continue;
      const b = next < hi ? next : hi;
      if (b > prev) {
        const spanVal = adaptPanel(prev, b, panelGL8(prev, b), 0);
        if (!Number.isFinite(spanVal)) return undefined;
        sum += spanVal;
      }
      prev = b;
      if (prev >= hi - 1e-14) break;
    }
    return sign * sum;
  };
}
/** Exact knot-span Green's area ½∮(x y' − y x') dt for a polynomial degree-<=3 3D curve projected onto a plane. */
function makePlanarCurveArea(pl: Plane, src: Curve): ((tA: number, tB: number) => number | undefined) | undefined {
  if (src.degree > 3 || !src.weights.every(w => w === 1)) return undefined;
  const [dom0, dom1] = curveDomain(src);
  const K = src.knots;
  const ox = pl.o[0], oy = pl.o[1], oz = pl.o[2];
  const e1x = pl.e1[0], e1y = pl.e1[1], e1z = pl.e1[2];
  const e2x = pl.e2[0], e2y = pl.e2[1], e2z = pl.e2[2];
  let d1: ReturnType<typeof curveD1Evaluator> | null = null;
  return (tA: number, tB: number): number | undefined => {
    if (tA === tB) return 0;
    const sign = tB > tA ? 1 : -1;
    const lo = Math.min(tA, tB), hi = Math.max(tA, tB);
    if (lo < dom0 - 1e-12 || hi > dom1 + 1e-12) return undefined;
    if (!d1) d1 = curveD1Evaluator(src);
    let sum = 0;
    let prev = lo;
    for (let i = 0; i <= K.length; i++) {
      const next = i < K.length ? K[i] : hi;
      if (next <= prev + 1e-14) continue;
      const b = next < hi ? next : hi;
      const dt = b - prev;
      if (dt > 0) {
        for (let gi = 0; gi < 3; gi++) {
          const { point, derivative } = d1(prev + dt * _GL3_X[gi]);
          const rx = point[0] - ox, ry = point[1] - oy, rz = point[2] - oz;
          const x = rx * e1x + ry * e1y + rz * e1z;
          const y = rx * e2x + ry * e2y + rz * e2z;
          const dx = derivative[0] * e1x + derivative[1] * e1y + derivative[2] * e1z;
          const dy = derivative[0] * e2x + derivative[1] * e2y + derivative[2] * e2z;
          sum += 0.5 * (x * dy - y * dx) * dt * _GL3_W[gi];
        }
      }
      prev = b;
      if (prev >= hi - 1e-14) break;
    }
    return sign * sum;
  };
}

export function appendAll<T>(dst: T[], src: readonly T[]): void {
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}
export function maxInputTolerance(...breps: readonly Brep[]): number {
  let m = 0;
  for (const b of breps) {
    for (const e of b.edges) m = Math.max(m, e.tolerance);
    for (const v of b.vertices) m = Math.max(m, v.tolerance);
  }
  return m;
}

interface CachedEdgeCurve3 {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly weights: readonly number[];
  readonly cp0: Curve['controlPoints'][number];
  readonly cpLast: Curve['controlPoints'][number];
  readonly kind: 'line' | 'arc' | 'param';
  readonly p: P3;
  readonly q: P3;
  readonly arc?: {
    readonly c: P3;
    readonly n: P3;
    readonly negN: P3;
    readonly r: number;
    readonly uFwd: P3;
    readonly uRev: P3;
    readonly sweep: number;
  };
  readonly t0?: number;
  readonly t1?: number;
}
const _edgeCurve3Cache = new WeakMap<Curve['controlPoints'], CachedEdgeCurve3>();

function cachedCurve3Pair(c: Curve): { fwd: Curve3; rev: Curve3 } {
  const deg = c.degree, cp = c.controlPoints, w = c.weights, last = cp.length - 1;
  const hit = last >= 0 ? _edgeCurve3Cache.get(cp) : undefined;
  if (hit && hit.degree === deg && hit.knots === c.knots && hit.weights === w && hit.cp0 === cp[0] && hit.cpLast === cp[last]) {
    if (hit.kind === 'line') {
      const p = clone3(hit.p), q = clone3(hit.q);
      return { fwd: { kind: 'line', p, q }, rev: { kind: 'line', p: q, q: p } };
    }
    if (hit.kind === 'arc' && hit.arc) {
      const a = hit.arc;
      return {
        fwd: { kind: 'arc', c: a.c, n: a.n, r: a.r, u: a.uFwd, sweep: a.sweep },
        rev: { kind: 'arc', c: a.c, n: a.negN, r: a.r, u: a.uRev, sweep: a.sweep },
      };
    }
    const at = curveEvaluator(c), t0 = hit.t0!, t1 = hit.t1!;
    return { fwd: { kind: 'param', at, t0, t1, src: c }, rev: { kind: 'param', at, t0: t1, t1: t0, src: c } };
  }
  let t0: number, t1: number, p: P3, q: P3;
  if (c.kind === 'curve' && deg >= 1 && last >= deg && c.knots.length === last + deg + 2 && w.length === last + 1
    && c.knots[0] === c.knots[deg] && c.knots[last + 1] === c.knots[last + deg + 1]
    && w[0] === 1 && w[last] === 1) {
    t0 = c.knots[deg]; t1 = c.knots[last + 1];
    p = clone3(cp[0]);
    q = clone3(cp[last]);
  } else {
    [t0, t1] = curveDomain(c); p = evaluateCurve(c, t0); q = evaluateCurve(c, t1);
  }
  if (isLineCurve(c)) {
    if (last >= 0) _edgeCurve3Cache.set(cp, { degree: deg, knots: c.knots, weights: w, cp0: cp[0], cpLast: cp[last], kind: 'line', p, q });
    return { fwd: { kind: 'line', p, q }, rev: { kind: 'line', p: q, q: p } };
  }
  const k = circleOf(c);
  if (!k) {
    const at = curveEvaluator(c);
    if (last >= 0) _edgeCurve3Cache.set(cp, { degree: deg, knots: c.knots, weights: w, cp0: cp[0], cpLast: cp[last], kind: 'param', p, q, t0, t1 });
    return { fwd: { kind: 'param', at, t0, t1, src: c }, rev: { kind: 'param', at, t0: t1, t1: t0, src: c } };
  }
  const total = k.spans.reduce((s, x) => s + x.phi, 0), n = scale(cross(k.e1, k.e2), k.sign), negN = neg(n);
  const uFwd = dir3(p, k.c), uRev = dir3(q, k.c);
  if (last >= 0) {
    _edgeCurve3Cache.set(cp, {
      degree: deg, knots: c.knots, weights: w, cp0: cp[0], cpLast: cp[last], kind: 'arc', p, q,
      arc: { c: k.c, n, negN, r: k.r, uFwd, uRev, sweep: total },
    });
  }
  return {
    fwd: { kind: 'arc', c: k.c, n, r: k.r, u: uFwd, sweep: total },
    rev: { kind: 'arc', c: k.c, n: negN, r: k.r, u: uRev, sweep: total },
  };
}

/** A B-rep edge (oriented by a coedge) as a 3D line or arc. */
export function curve3(c: Curve, forward: boolean): Curve3 {
  const pair = cachedCurve3Pair(c);
  return forward ? pair.fwd : pair.rev;
}
/** A 3D curve in a face's 2D domain. */
export function curve2(f: { surf: Surf }, k: Curve3, tol: number, tag?: string): CurveSegment2 {
  const t = tag === undefined ? {} : { tag };
  const s = f.surf;
  // On a general surface every boundary is a curve in the domain; at a pole it takes the free
  // coordinate it arrives with (the pole is a whole side of the domain).
  if (s.kind === 'nurbs') {
    // Fast exact path for boundary isocurves (e.g. offset-cavity cell grid edges): emit an exact 2D line
    // without running tabulated() Hermite subdivision or nurbsParam inversion.
    if (k.kind === 'param' && k.src && !s.poles.length) {
      const isoSeg = tryExactNurbsIsoCurve2D(s, k.src, k.t0, k.t1, k.at, t, k.exact);
      if (isoSeg) return isoSeg;
    }
    let at3: (x: number) => P3;
    let d3: ((x: number, out: Float64Array) => void) | undefined;
    if (k.kind === 'param') {
      at3 = k.at;
    } else if (k.kind === 'line') {
      const px = k.p[0], py = k.p[1], pz = k.p[2];
      const dx = k.q[0] - px, dy = k.q[1] - py, dz = k.q[2] - pz;
      at3 = (x: number): P3 => [px + dx * x, py + dy * x, pz + dz * x];
      d3 = (_x: number, out: Float64Array): void => { out[0] = dx; out[1] = dy; out[2] = dz; };
    } else {
      const cx = k.c[0], cy = k.c[1], cz = k.c[2], r = k.r;
      const ux = k.u[0] * r, uy = k.u[1] * r, uz = k.u[2] * r;
      const nx = k.n[0], ny = k.n[1], nz = k.n[2];
      const vx = (ny * k.u[2] - nz * k.u[1]) * r, vy = (nz * k.u[0] - nx * k.u[2]) * r, vz = (nx * k.u[1] - ny * k.u[0]) * r;
      at3 = (x: number): P3 => {
        const c = Math.cos(x), si = Math.sin(x);
        return [cx + ux * c + vx * si, cy + uy * c + vy * si, cz + uz * c + vz * si];
      };
      d3 = (x: number, out: Float64Array): void => {
        const c = Math.cos(x), si = Math.sin(x);
        out[0] = -ux * si + vx * c; out[1] = -uy * si + vy * c; out[2] = -uz * si + vz * c;
      };
    }
    const t0 = k.kind === 'param' ? k.t0 : 0, t1 = k.kind === 'param' ? k.t1 : k.kind === 'line' ? 1 : k.sweep, span = t1 - t0;
    // Projections warm-start from the curve's interior midpoint (stays safely away from endpoint poles).
    const hint = { p: nurbsParam(s, at3((t0 + t1) / 2)) };
    const poleTol = Math.max(1e-9 * (s.size + 1), Math.min(tol, 1e-6 * (s.size + 1)));
    const poleTol2 = poleTol * poleTol;
    const gAt = (x: number, P: P3): XY => {
      if (s.poles.length) {
        const px = P[0], py = P[1], pz = P[2];
        for (let pi = 0; pi < s.poles.length; pi++) {
          const o = s.poles[pi];
          const dx = px - o.point[0], dy = py - o.point[1], dz = pz - o.point[2];
          if (dx * dx + dy * dy + dz * dz <= poleTol2) {
            // The limit along the curve: extrapolated from two points a little inside it.
            const toward = Math.abs(x - t0) < Math.abs(x - t1) ? 1 : -1;
            const n1 = to2(f, at3(x + toward * 1e-3 * span), hint), n2 = to2(f, at3(x + toward * 2e-3 * span), hint);
            const uMin = Math.min(s.U[0] * s.ku, s.U[1] * s.ku), uMax = Math.max(s.U[0] * s.ku, s.U[1] * s.ku);
            const vMin = Math.min(s.V[0] * s.kv, s.V[1] * s.kv), vMax = Math.max(s.V[0] * s.kv, s.V[1] * s.kv);
            return o.along === 0
              ? [Math.min(uMax, Math.max(uMin, 2 * n1[0] - n2[0])), o.at]
              : [o.at, Math.min(vMax, Math.max(vMin, 2 * n1[1] - n2[1]))];
          }
        }
      }
      return to2(f, P, hint);
    };
    const g = (x: number): XY => gAt(x, at3(x));
    // (The source curve's interior knots as fractions of the range: its pieces' joins, D150.)
    const breaks = k.kind === 'param' && k.src ? [...new Set(k.src.knots)].map(x => (x - t0) / (t1 - t0)).filter(u => u > 0 && u < 1) : [];
    return { kind: 'curve', f: s.exactDomainMap ? memo(g) : tabulated(s, g, gAt, at3, t0, t1, breaks, s.poles.length ? 32 : 16, hint, d3, tol), t0, t1, src: at3, ...t, ...(k.kind !== 'param' || k.exact ? { exact: true } : {}), ...(k.kind === 'param' && k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
  }
  if (k.kind === 'param') {
    const at = k.at as ((t: number) => P3) & { readonly into?: (t: number, out: Float64Array) => void };
    const fastArea = k.src
      ? (s.kind === 'plane' ? makePlanarCurveArea(s, k.src) : s.kind === 'cylinder' ? makeCylinderCurveArea(s, k.src) : undefined)
      : undefined;
    if (at.into) {
      const atInto = at.into;
      const fn = ((x: number): XY => {
        atInto(x, _to2P3);
        const out: [number, number] = [0, 0];
        to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out);
        return out;
      }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void; area?: (t0: number, t1: number) => number | undefined };
      fn.into = (x, out) => { atInto(x, _to2P3); to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out); };
      if (fastArea) fn.area = fastArea;
      return { kind: 'curve', f: fn, t0: k.t0, t1: k.t1, src: k.at, ...t, ...(k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
    }
    const cf = cached(x => to2(f, k.at(x))) as CurveEval2 & { area?: (t0: number, t1: number) => number | undefined };
    if (fastArea) cf.area = fastArea;
    return { kind: 'curve', f: cf, t0: k.t0, t1: k.t1, src: k.at, ...t, ...(k.src ? { srcCurve: k.src } : {}) } as CurveSegment2;
  }
  if (k.kind === 'line') {
    const a = to2(f, k.p), b = to2(f, k.q);
    if (s.kind === 'cylinder') {
      const circ = 2 * Math.PI * s.r;
      const rawDU = Math.abs(a[0] - b[0]);
      const dU = circ > 0 ? Math.min(rawDU, Math.abs(circ - rawDU)) : rawDU;
      if (dU > Math.max(tol, 1e-9 * s.r)) {
        // A retained short chord or stitched generator can be within the stitch's vertex-merge radius of the wall.
        // Its radial squared distance is a convex quadratic: endpoints give the maximum, its vertex the minimum.
        const radial = (x: P3): P3 => { const d = sub(x, s.c); return subScaled(d, s.a, dot(d, s.a)); };
        const p = radial(k.p), q = radial(k.q), radialStep = sub(q, p);
        const radialStepSquared = lenSq(radialStep);
        const nearest = radialStepSquared ? clamp(-dot(p, radialStep) / radialStepSquared, 0, 1) : 0;
        const minRadius = len(addScaled(p, radialStep, nearest)), maxRadius = Math.max(len(p), len(q));
        const reach = booleanTolerancesFromBase(tol).vertexMergeTol;
        if (!(s.r > tol && dU < Math.PI * s.r
          && Math.max(Math.abs(minRadius - s.r), Math.abs(maxRadius - s.r)) <= reach))
          brepGeometry('analytic Boolean: a straight edge on a cylinder runs across its axis direction');
        const chord = sub(k.q, k.p);
        const at = (u: number): P3 => addScaled(k.p, chord, u);
        s.mappedChord = true;
        return { kind: 'curve', f: cached(u => to2(f, at(u))), t0: 0, t1: 1, src: at, exact: true, ...t } as CurveSegment2 & { exact: true };
      }
    }
    return { kind: 'line', a, b: s.kind === 'cylinder' ? [a[0], b[1]] : b, ...t };
  }
  const start = arcAt(k, 0);
  if (s.kind === 'plane') {
    const c2 = to2(f, k.c), a = to2(f, start), turn = dot(k.n, s.n);
    // (A short arc tilted off its face's plane, its points within the stitch's merge radius of it — rebuilt through end
    // vertices the stitch moved — maps into the plane as a curve, as one on a cylinder's wall does (D202). One farther
    // off is refused. L4 fuzz 20261024 #112, D262.)
    if (Math.abs(Math.abs(turn) - 1) > 1e-9) {
      if (!arcNearPlane(k, s, booleanTolerancesFromBase(tol).vertexMergeTol)) brepGeometry('analytic Boolean: an arc does not lie in its plane');
      const at = (x: number) => arcAt(k, x); return { kind: 'curve', f: cached(x => to2(f, at(x))), t0: 0, t1: k.sweep, src: at, ...t } as CurveSegment2;
    }
    return { kind: 'arc', c: c2, r: k.r, t0: Math.atan2(a[1] - c2[1], a[0] - c2[0]), sweep: k.sweep * Math.sign(turn), ...t };
  }
  const along = dot(k.n, s.a);
  // (An arc on the wall that is no cross-section — a short piece of a traced curve made an exact arc within the tolerance,
  // as any curve's is: a sphere's meeting with the cylinder, 0.06 mm of it — maps into the domain as a curve does.
  // L4 fuzz 176, D202.)
  if (Math.abs(Math.abs(along) - 1) > 1e-9) { const at = (x: number) => arcAt(k, x); return { kind: 'curve', f: cached(x => to2(f, at(x))), t0: 0, t1: k.sweep, src: at, ...t } as CurveSegment2; }
  const a = to2(f, start);
  return { kind: 'line', a, b: [a[0] + s.s * s.r * k.sweep * Math.sign(along), a[1]], ...t };
}
/** Whether an arc's points (17 along it) all lie within `reach` of a plane. */
function arcNearPlane(k: Extract<Curve3, { kind: 'arc' }>, P: Plane, reach: number): boolean {
  for (let i = 0; i <= 16; i++) if (Math.abs(dotSub(arcAt(k, k.sweep * i / 16), P.o, P.n)) > reach) return false;
  return true;
}
/**
 * A curve's map into a general patch's domain, tabulated once at 129 exact projections with exact
 * derivatives (the surface Jacobian's pseudo-inverse applied to the curve's tangent) and evaluated by
 * cubic Hermite interpolation: about (span / 128)⁴ off, far below tolerance, where every exact
 * evaluation would cost a Newton projection. Curves through a pole (a singular map) stay exact.
 * `breaks` (fractions of the range): the source curve's interior knots, made samples too, each with its
 * tangent from either side — a curve of C0 pieces (an edge of two fitted spans meeting at a corner) is
 * interpolated piece by piece; one sample's tangent averaged across such a knot put both intervals beside
 * it up to 4e-4 mm off (a bevel pair's toe edges, D150).
 */
function tryExactNurbsIsoCurve2D(
  s: Nurbs,
  c: Curve,
  t0: number,
  t1: number,
  at: (x: number) => P3,
  t: { readonly tag?: string },
  exact?: boolean,
): CurveSegment2 | null {
  const [d0, d1] = curveDomain(c);
  const epsDom = 1e-12 * Math.max(1, d1 - d0);
  if (Math.abs(t0 - d0) > epsDom || Math.abs(t1 - d1) > epsDom) return null;
  const S = s.S, cp = c.controlPoints, nU = S.controlPoints.length, nV = S.controlPoints[0].length;
  const epsCoord = 1e-12 * (s.size + 1);
  const sameKnots = (ck: readonly number[], sk: readonly number[], rev: boolean): boolean => {
    const cSpan = ck[ck.length - 1] - ck[0], sSpan = sk[sk.length - 1] - sk[0];
    if (ck.length !== sk.length || !(cSpan > 0) || !(sSpan > 0)) return false;
    for (let i = 0; i < ck.length; i++) {
      const sf = rev ? 1 - (sk[sk.length - 1 - i] - sk[0]) / sSpan : (sk[i] - sk[0]) / sSpan;
      if (Math.abs((ck[i] - ck[0]) / cSpan - sf) > 1e-12) return false;
    }
    return true;
  };
  const match = (col: boolean, idx: number, rev: boolean): boolean => {
    const n = col ? nU : nV, deg = col ? S.degreeU : S.degreeV, sk = col ? S.knotsU : S.knotsV;
    if (c.degree !== deg || cp.length !== n || !sameKnots(c.knots, sk, rev)) return false;
    for (let i = 0; i < n; i++) {
      const j = rev ? n - 1 - i : i;
      const a = cp[i], b = col ? S.controlPoints[j][idx] : S.controlPoints[idx][j];
      const w = col ? S.weights[j][idx] : S.weights[idx][j];
      if (Math.abs(a[0] - b[0]) > epsCoord || Math.abs(a[1] - b[1]) > epsCoord || Math.abs(a[2] - b[2]) > epsCoord || Math.abs(c.weights[i] - w) > 1e-12) return false;
    }
    return true;
  };
  const u0 = s.U[0] * s.ku, u1 = s.U[1] * s.ku, v0 = s.V[0] * s.kv, v1 = s.V[1] * s.kv;
  const sides: readonly (readonly [boolean, number, XY, XY])[] = [
    [true, 0, [u0, v0], [u1, v0]],
    [true, nV - 1, [u0, v1], [u1, v1]],
    [false, 0, [u0, v0], [u0, v1]],
    [false, nU - 1, [u1, v0], [u1, v1]],
  ];
  const makeIso = (a: XY, b: XY): CurveSegment2 => {
    const ax = a[0], ay = a[1], dx = b[0] - ax, dy = b[1] - ay, invSpan = 1 / (t1 - t0);
    // Preserve src / srcCurve / [t0, t1] so curve3Of keeps the exact NURBS boundary edge instead of re-sampling a UV line (#5691).
    return {
      kind: 'curve',
      f: (x: number): XY => { const u = (x - t0) * invSpan; return [ax + dx * u, ay + dy * u]; },
      t0, t1, src: at, srcCurve: c,
      ...(exact ? { exact: true } : {}),
      ...t,
    } as CurveSegment2;
  };
  for (const [col, idx, a, b] of sides) {
    if (match(col, idx, false)) return makeIso(a, b);
    if (match(col, idx, true)) return makeIso(b, a);
  }
  return null;
}
function tabulated(s: Nurbs, g: (x: number) => XY, gAt: (x: number, P: P3) => XY, at3: (x: number) => P3, t0: number, t1: number, breaks: readonly number[] = [], N = 128, hint?: { p: XY }, d3?: (x: number, out: Float64Array) => void, edgeTol = 0): CurveEval2 {
  const exact = memo(g), span = t1 - t0;
  // Sample fractions: the uniform 32 with the breaks among them (adaptive subdivision refines any steep span).
  const inner = breaks.filter(b => b > 1e-9 && b < 1 - 1e-9).sort((a, b) => a - b);
  const F: number[] = [], isBreak: boolean[] = [];
  for (let i = 0, k = 0; i <= N; i++) {
    const u = i / N;
    while (k < inner.length && inner[k] < u - 1e-9) { F.push(inner[k]); isBreak.push(true); k++; }
    if (k < inner.length && Math.abs(inner[k] - u) <= 1e-9) { F.push(inner[k]); isBreak.push(true); k++; continue; }
    F.push(u); isBreak.push(false);
  }
  let table: { p: XY[]; data: Float64Array; Farr: Float64Array; uniform: boolean; exactMask: Uint8Array | null } | null | false = null, n = F.length - 1, lastA = 0;
  const build = () => {
    // (Beside a pole the map turns fast — much of a turn of u where a curve passes a ball's pole 0.02 mm off, between two
    // samples — and the Hermite pieces overshoot there, a loop in the domain. Samples are added where the curve passes
    // nearer a pole than twice their spacing. L4 fuzz 20261024 #138, D250.)
    if (s.poles.length) { nearPoles(F, isBreak, s.poles, at3, t0, span, s.size); n = F.length - 1; }
    const p: XY[] = [], P3s: P3[] = [], dl: (XY | null)[] = [], dr: (XY | null)[] = [];
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const fit3dTol = 2 * linearToleranceMM(s.size), fit3dTol2 = fit3dTol * fit3dTol;
    const maxOffSurf = Math.max(booleanTolerancesFromBase(10 * linearToleranceMM(s.size)).marchTol, Number.isFinite(edgeTol) && edgeTol > 0 ? 2 * edgeTol : 0);
    const maxOffSurf2 = maxOffSurf * maxOffSurf;
    const uMin = Math.min(s.U[0] * s.ku, s.U[1] * s.ku), uMax = Math.max(s.U[0] * s.ku, s.U[1] * s.ku);
    const vMin = Math.min(s.V[0] * s.kv, s.V[1] * s.kv), vMax = Math.max(s.V[0] * s.kv, s.V[1] * s.kv);
    const domainPad = 1e-12 * (s.size + 1);
    const inDomain = (ux: number, vx: number): boolean => ux >= uMin - domainPad && ux <= uMax + domainPad && vx >= vMin - domainPad && vx <= vMax + domainPad;
    const poleReach = 1e-3 * (s.size + 1), poleReach2 = poleReach * poleReach;
    const samplePoleTol = 1e-6 * (s.size + 1), samplePoleTol2 = samplePoleTol * samplePoleTol;
    const evInto = s.evInto;
    const uLo = s.U[0], uHi = s.U[1], vLo = s.V[0], vHi = s.V[1];
    // Measures whether (ux, vx) differs from the box-constrained closest point of pm on S by more than fit3dTol.
    // Curves fitted within modeling tolerance (e.g. offset-cavity cell edges) can sit slightly off S in the
    // normal or outward-clamped boundary direction; subtracting irreducible KKT residual avoids subdividing to 2048.
    const eval3Err2 = (ux: number, vx: number, pm: P3): number => {
      const uu = Math.min(uHi, Math.max(uLo, ux / s.ku)), vv = Math.min(vHi, Math.max(vLo, vx / s.kv));
      let dx: number, dy: number, dz: number;
      const hasD1 = !!(s.d1Into && s.d1Into(uu, vv, _rateD1));
      if (hasD1) {
        dx = pm[0] - _rateD1[0]; dy = pm[1] - _rateD1[1]; dz = pm[2] - _rateD1[2];
      } else if (evInto) {
        evInto(uu, vv, _abP0);
        dx = pm[0] - _abP0[0]; dy = pm[1] - _abP0[1]; dz = pm[2] - _abP0[2];
      } else {
        const q = s.ev(uu, vv);
        dx = pm[0] - q[0]; dy = pm[1] - q[1]; dz = pm[2] - q[2];
      }
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= fit3dTol2 || !hasD1 || d2 > maxOffSurf2) return d2;
      const su0 = _rateD1[3], su1 = _rateD1[4], su2 = _rateD1[5];
      const sv0 = _rateD1[6], sv1 = _rateD1[7], sv2 = _rateD1[8];
      const g11 = su0 * su0 + su1 * su1 + su2 * su2, g12 = su0 * sv0 + su1 * sv1 + su2 * sv2, g22 = sv0 * sv0 + sv1 * sv1 + sv2 * sv2;
      const det = g11 * g22 - g12 * g12;
      if (!(g11 > 0 && g22 > 0 && det > 1e-12 * g11 * g22)) return d2;
      const r1 = su0 * dx + su1 * dy + su2 * dz, r2 = sv0 * dx + sv1 * dy + sv2 * dz;
      let du = (r1 * g22 - r2 * g12) / det;
      let dv = (g11 * r2 - g12 * r1) / det;
      // Match nurbsParam's clamped Gauss-Newton fixed point: T(u, v) = clamp((u, v) + (du, dv), domain).
      // Re-solving 1D active-set motion along a sheared boundary (g12 != 0) disagrees with nurbsParam's
      // fixed point and causes boundary curves to subdivide to the 2048 cap without reducing error.
      const cu = uu + du, cv = vv + dv;
      if (cu < uLo || cu > uHi || cv < vLo || cv > vHi) {
        du = (cu < uLo ? uLo : cu > uHi ? uHi : cu) - uu;
        dv = (cv < vLo ? vLo : cv > vHi ? vHi : cv) - vv;
        const tx = su0 * du + sv0 * dv, ty = su1 * du + sv1 * dv, tz = su2 * du + sv2 * dv;
        return tx * tx + ty * ty + tz * tz;
      }
      // Unconstrained tangent projection: |du*Su + dv*Sv|^2 == r1*du + r2*dv.
      const step2 = r1 * du + r2 * dv;
      return step2 > 0 ? step2 : 0;
    };
    const rateXYZ = (q: XY, dPx: number, dPy: number, dPz: number, towardX?: number, towardY?: number): XY | null => {
      const u = Math.min(s.U[1], Math.max(s.U[0], q[0] / s.ku)), v = Math.min(s.V[1], Math.max(s.V[0], q[1] / s.kv));
      let su0: number, su1: number, su2: number, sv0: number, sv1: number, sv2: number;
      if (towardX === undefined && s.d1Into && s.d1Into(u, v, _rateD1)) {
        su0 = _rateD1[3]; su1 = _rateD1[4]; su2 = _rateD1[5];
        sv0 = _rateD1[6]; sv1 = _rateD1[7]; sv2 = _rateD1[8];
      } else {
        const hu = 1e-7 * (s.U[1] - s.U[0]), hv = 1e-7 * (s.V[1] - s.V[0]);
        const su = towardX !== undefined && towardX * s.ku < 0 ? -1 : 1, sv = towardY !== undefined && towardY * s.kv < 0 ? -1 : 1;
        const ua = u + su * hu <= s.U[1] && u + su * hu >= s.U[0] ? u + su * hu : u - su * hu;
        const va = v + sv * hv <= s.V[1] && v + sv * hv >= s.V[0] ? v + sv * hv : v - sv * hv;
        const invDu = 1 / (ua - u), invDv = 1 / (va - v);
        if (evInto) {
          evInto(ua, v, _abP1); evInto(u, v, _abP0); evInto(u, va, _abP2);
          su0 = (_abP1[0] - _abP0[0]) * invDu; su1 = (_abP1[1] - _abP0[1]) * invDu; su2 = (_abP1[2] - _abP0[2]) * invDu;
          sv0 = (_abP2[0] - _abP0[0]) * invDv; sv1 = (_abP2[1] - _abP0[1]) * invDv; sv2 = (_abP2[2] - _abP0[2]) * invDv;
        } else {
          const Q = s.ev(u, v), Qu = s.ev(ua, v), Qv = s.ev(u, va);
          su0 = (Qu[0] - Q[0]) * invDu; su1 = (Qu[1] - Q[1]) * invDu; su2 = (Qu[2] - Q[2]) * invDu;
          sv0 = (Qv[0] - Q[0]) * invDv; sv1 = (Qv[1] - Q[1]) * invDv; sv2 = (Qv[2] - Q[2]) * invDv;
        }
      }
      const g11 = su0 * su0 + su1 * su1 + su2 * su2, g12 = su0 * sv0 + su1 * sv1 + su2 * sv2, g22 = sv0 * sv0 + sv1 * sv1 + sv2 * sv2;
      const det = g11 * g22 - g12 * g12;
      if (!(g11 > 0 && g22 > 0 && det > 1e-12 * g11 * g22)) return null;
      const r1 = su0 * dPx + su1 * dPy + su2 * dPz, r2 = sv0 * dPx + sv1 * dPy + sv2 * dPz;
      return [(r1 * g22 - r2 * g12) / det * s.ku, (g11 * r2 - g12 * r1) / det * s.kv];
    };
    const poles = s.poles, hasPoles = poles.length > 0;
    const sampleInto = (frac: number, brk: boolean, idx: number): void => {
      const x = t0 + span * frac, P = at3(x), q = gAt(x, P);
      let l: XY | null = null, r: XY | null = null;
      let atPole = false;
      if (hasPoles) {
        const px = P[0], py = P[1], pz = P[2];
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          const dx = px - op[0], dy = py - op[1], dz = pz - op[2];
          if (dx * dx + dy * dy + dz * dz <= samplePoleTol2) { atPole = true; break; }
        }
      }
      if (!atPole) {
        const h = 1e-6 * span;
        if (brk) {
          const dirSign = span < 0 ? -1 : 1;
          const absH = Math.abs(h);
          const side = (sg: 1 | -1): XY | null => {
            let a: P3, b: P3, qa: XY, inv: number;
            try {
              a = at3(x + sg * h);
              b = at3(x + sg * 2 * h);
              qa = gAt(x + sg * 2 * h, b);
              inv = 1 / (2 * sg * h);
            } catch {
              const stepSign = sg * dirSign;
              const avail = stepSign > 0 ? hi - x : x - lo;
              if (!(avail > 0)) return null;
              const step = Math.min(absH, 0.49 * avail);
              if (!(step > 0)) return null;
              const delta = stepSign * step;
              const xa = clamp(x + delta, lo, hi);
              const xb = clamp(x + 2 * delta, lo, hi);
              if (xa === x || xb === xa) return null;
              a = at3(xa);
              b = at3(xb);
              qa = gAt(xb, b);
              inv = 1 / (2 * delta);
            }
            return rateXYZ(
              q,
              (-3 * P[0] + 4 * a[0] - b[0]) * inv,
              (-3 * P[1] + 4 * a[1] - b[1]) * inv,
              (-3 * P[2] + 4 * a[2] - b[2]) * inv,
              qa[0] - q[0], qa[1] - q[1],
            );
          };
          l = side(-1); r = side(1);
        } else if (d3) {
          d3(x, _to2P3);
          const d = rateXYZ(q, _to2P3[0], _to2P3[1], _to2P3[2]);
          l = d; r = d;
        } else {
          const xa = clamp(x - h, lo, hi), xb = clamp(x + h, lo, hi);
          const pa = at3(xa), pb = at3(xb), inv = 1 / (xb - xa);
          const d = rateXYZ(q, (pb[0] - pa[0]) * inv, (pb[1] - pa[1]) * inv, (pb[2] - pa[2]) * inv);
          l = d; r = d;
        }
      }
      if (idx >= p.length) {
        p.push(q); P3s.push(P); dl.push(l); dr.push(r);
      } else {
        F.splice(idx, 0, frac); isBreak.splice(idx, 0, brk);
        p.splice(idx, 0, q); P3s.splice(idx, 0, P); dl.splice(idx, 0, l); dr.splice(idx, 0, r);
      }
    };
    const invKu = 1 / s.ku, invKv = 1 / s.kv;
    for (let i = 0; i <= n; i++) {
      // Linearly extrapolate Newton seed from the two prior samples so Newton converges in 1–2 steps.
      if (hint && i >= 2 && idxStepOk(F, i)) {
        const q1 = p[i - 1], q0 = p[i - 2];
        const ratio = (F[i] - F[i - 1]) / (F[i - 1] - F[i - 2]);
        const pu = (q1[0] + (q1[0] - q0[0]) * ratio) * invKu;
        const pv = (q1[1] + (q1[1] - q0[1]) * ratio) * invKv;
        if (pu >= uLo && pu <= uHi && pv >= vLo && pv <= vHi) {
          hint.p = [pu, pv];
        }
      }
      sampleInto(F[i], isBreak[i], i);
    }
    const intervalOvershoots = (p0: XY, r0: XY, p1: XY, l1: XY, H: number, P0: P3, P1: P3, xm: number): boolean => {
      if (!inDomain(p0[0], p0[1]) || !inDomain(p1[0], p1[1])) return false;
      let pmCached: P3 | null = null;
      if (hasPoles) {
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          let dx = P0[0] - op[0], dy = P0[1] - op[1], dz = P0[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
          dx = P1[0] - op[0]; dy = P1[1] - op[1]; dz = P1[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
        }
        pmCached = at3(xm);
        for (let pi = 0; pi < poles.length; pi++) {
          const op = poles[pi].point;
          const dx = pmCached[0] - op[0], dy = pmCached[1] - op[1], dz = pmCached[2] - op[2];
          if (dx * dx + dy * dy + dz * dz <= poleReach2) return false;
        }
      }
      const qm0 = 0.5 * (p0[0] + p1[0]) + 0.125 * (r0[0] - l1[0]) * H;
      const qm1 = 0.5 * (p0[1] + p1[1]) + 0.125 * (r0[1] - l1[1]) * H;
      if (!inDomain(qm0, qm1)) return true;
      if (!inDomain(p0[0] + r0[0] * H / 3, p0[1] + r0[1] * H / 3) || !inDomain(p1[0] - l1[0] * H / 3, p1[1] - l1[1] * H / 3)) return true;
      const pm = pmCached ?? at3(xm);
      return eval3Err2(qm0, qm1, pm) > fit3dTol2;
    };
    // Zero the normal-to-boundary derivative component on both ends of an interval whose endpoints both sit on
    // the same surface boundary (keeping the Hermite piece strictly on that boundary), only when the clamped
    // Hermite midpoint matches the box-constrained closest point of pm on S within fit3dTol (an arc bowing
    // inward away from the boundary has a feasible inward KKT step and still subdivides).
    const clampBoundaryInterval = (i: number, H: number, P0: P3, P1: P3, xm: number): boolean => {
      const p0 = p[i], p1 = p[i + 1], rc: XY = [dr[i]![0], dr[i]![1]], lc: XY = [dl[i + 1]![0], dl[i + 1]![1]];
      let changed = false;
      for (let a = 0; a < 2; a++) {
        const lo = a ? vMin : uMin, hi = a ? vMax : uMax;
        if ((p0[a] <= lo + domainPad && p1[a] <= lo + domainPad) || (p0[a] >= hi - domainPad && p1[a] >= hi - domainPad)) {
          if (rc[a] !== 0 || lc[a] !== 0) { rc[a] = 0; lc[a] = 0; changed = true; }
        }
      }
      if (!changed || intervalOvershoots(p0, rc, p1, lc, H, P0, P1, xm)) return false;
      dr[i] = rc; dl[i + 1] = lc;
      return true;
    };
    // Adaptively subdivide non-pole interior intervals where steep inverse Jacobians cause Hermite overshoot or 3D error.
    let hadNullRate = false;
    for (let i = 0; i <= n; i++) if (!dl[i] || !dr[i]) { hadNullRate = true; break; }
    let hitCap = false;
    for (let i = 0; i + 1 < F.length;) {
      const hFrac = F[i + 1] - F[i], H = hFrac * span, r0 = dr[i], l1 = dl[i + 1];
      if (r0 && l1) {
        if (hFrac > 1 / 32768 && F.length < 2048) {
          const fm = 0.5 * (F[i] + F[i + 1]), xm = t0 + span * fm;
          if (intervalOvershoots(p[i], r0, p[i + 1], l1, H, P3s[i], P3s[i + 1], xm)
            && !clampBoundaryInterval(i, H, P3s[i], P3s[i + 1], xm)) {
            sampleInto(fm, false, i + 1);
            if (!dl[i + 1] || !dr[i + 1]) hadNullRate = true;
            continue;
          }
        } else {
          hitCap = true;
        }
      }
      i++;
    }
    n = F.length - 1;
    // Second-order one-sided differences over the (uneven) samples where the Jacobian is singular.
    const fill = (d: (XY | null)[]): XY[] | false => {
      const out: XY[] = [];
      for (let i = 0; i <= n; i++) {
        const di = d[i]; if (di) { out.push(di); continue; }
        const [j1, j2] = i + 2 <= n && (i === 0 || i < n / 2) ? [i + 1, i + 2] : i - 2 >= 0 ? [i - 1, i - 2] : [-1, -1];
        if (j1 < 0) return false;
        const h1 = span * (F[j1] - F[i]), h2 = span * (F[j2] - F[i]);
        out.push([0, 1].map(k => ((p[j1][k] - p[i][k]) * h2 * h2 - (p[j2][k] - p[i][k]) * h1 * h1) / (h1 * h2 * (h2 - h1))) as XY);
      }
      return out;
    };
    let L = hadNullRate ? fill(dl) : (dl as XY[]);
    let R = hadNullRate ? fill(dr) : (dr as XY[]);
    if (!L || !R) return false;
    // Refine pole-adjacent intervals whose endpoint rate is singular (#5261) so the one-sided Hermite cubic stays
    // within fit3dTol smoothly instead of leaving a coarse arc or triggering noisy near-pole Newton evaluations.
    if (hadNullRate && hasPoles) {
      for (let pass = 0; pass < 6 && F.length < 2048; pass++) {
        let added = 0;
        for (let i = n - 1; i >= 0 && F.length < 2048; i--) {
          const hFrac = F[i + 1] - F[i];
          if ((!dr[i] || !dl[i + 1]) && hFrac > 1 / 4096) {
            const fm = 0.5 * (F[i] + F[i + 1]), pm = at3(t0 + span * fm);
            let nearP = false;
            for (let pi = 0; pi < poles.length; pi++) {
              const op = poles[pi].point;
              const dx = pm[0] - op[0], dy = pm[1] - op[1], dz = pm[2] - op[2];
              if (dx * dx + dy * dy + dz * dz <= samplePoleTol2) { nearP = true; break; }
            }
            if (!nearP) {
              const H = hFrac * span;
              const qm0 = 0.5 * (p[i][0] + p[i + 1][0]) + 0.125 * (R[i][0] - L[i + 1][0]) * H;
              const qm1 = 0.5 * (p[i][1] + p[i + 1][1]) + 0.125 * (R[i][1] - L[i + 1][1]) * H;
              if (!inDomain(qm0, qm1) || eval3Err2(qm0, qm1, pm) > fit3dTol2) {
                sampleInto(fm, false, i + 1);
                added++;
              }
            }
          }
        }
        if (!added) break;
        n = F.length - 1;
        const nL = fill(dl), nR = fill(dr);
        if (!nL || !nR) return false;
        L = nL; R = nR;
      }
    }
    // Only re-check intervals whose rates were filled via one-sided differences or where subdivision hit the cap.
    let exactMask: Uint8Array | null = null;
    if (hadNullRate || hitCap) {
      for (let i = 0; i < n; i++) {
        if (!hitCap && dr[i] && dl[i + 1]) continue;
        const H = (F[i + 1] - F[i]) * span;
        if (intervalOvershoots(p[i], R[i], p[i + 1], L[i + 1], H, P3s[i], P3s[i + 1], t0 + span * 0.5 * (F[i] + F[i + 1]))) {
          exactMask ??= new Uint8Array(n);
          exactMask[i] = 1;
        }
      }
    }
    // Near a singular pole, intervalOvershoots skips Newton subdivision, yet inverse-Jacobian slopes
    // can reach ~1e9 and launch the Hermite cubic thousands of units outside the parameter domain.
    // Enforce Bernstein convex-hull containment: if either inner Bezier control point exits the domain,
    // evaluate that interval directly via exact(x).
    if (hasPoles) {
      for (let i = 0; i < n; i++) {
        if (exactMask && exactMask[i]) continue;
        const H3 = (F[i + 1] - F[i]) * span / 3;
        if (!inDomain(p[i][0] + R[i][0] * H3, p[i][1] + R[i][1] * H3)
          || !inDomain(p[i + 1][0] - L[i + 1][0] * H3, p[i + 1][1] - L[i + 1][1] * H3)) {
          exactMask ??= new Uint8Array(n);
          exactMask[i] = 1;
        }
      }
    }
    const data = new Float64Array((n + 1) * 6);
    for (let i = 0, o = 0; i <= n; i++, o += 6) {
      data[o] = p[i][0]; data[o + 1] = p[i][1];
      data[o + 2] = L[i][0]; data[o + 3] = L[i][1];
      data[o + 4] = R[i][0]; data[o + 5] = R[i][1];
    }
    const Farr = Float64Array.from(F);
    return { p, data, Farr, uniform: inner.length === 0 && n === N, exactMask };
  };
  const evalInto = (x: number, out: [number, number]): void => {
    if (table === null) table = build();
    if (table === false || !(span !== 0)) {
      const r = exact(x);
      out[0] = r[0]; out[1] = r[1];
      return;
    }
    const f = (x - t0) / span;
    const Farr = table.Farr;
    // Fast-path cached interval hint (golden-search / monotonic sweeps), then uniform O(1) index, else binary search.
    let a = lastA, b = a + 1;
    if (!(f >= Farr[a] && f < Farr[b])) {
      let found = false;
      if (table.uniform && f >= 0 && f < 1) {
        const idx = (f * n) | 0;
        if (idx >= 0 && idx < n && f >= Farr[idx] && f < Farr[idx + 1]) {
          a = idx; b = idx + 1; found = true;
        }
      }
      if (!found) {
        a = 0; b = n;
        while (b - a > 1) { const m = (a + b) >> 1; if (Farr[m] <= f) a = m; else b = m; }
      }
      lastA = a;
    }
    const fa = Farr[a], h = Farr[b] - fa, u = (f - fa) / h;
    if (u <= 0) { const pa = table.p[a]; out[0] = pa[0]; out[1] = pa[1]; return; }
    if (u >= 1) { const pb = table.p[b]; out[0] = pb[0]; out[1] = pb[1]; return; }
    if (table.exactMask && table.exactMask[a]) { const r = exact(x); out[0] = r[0]; out[1] = r[1]; return; }
    const u2 = u * u, u3 = u2 * u, H = h * span;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * H, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * H;
    const d = table.data, oa = a * 6, ob = b * 6;
    out[0] = d[oa] * h00 + d[oa + 4] * h10 + d[ob] * h01 + d[ob + 2] * h11;
    out[1] = d[oa + 1] * h00 + d[oa + 5] * h10 + d[ob + 1] * h01 + d[ob + 3] * h11;
  };
  const fn = ((x: number): XY => {
    const out: [number, number] = [0, 0];
    evalInto(x, out);
    return out;
  }) as ((x: number) => XY) & { into?: (t: number, out: [number, number]) => void; area?: (tA: number, tB: number) => number | undefined };
  fn.into = evalInto;
  // Exact 3-point Gauss–Legendre Green's area over active cubic Hermite spans (degree-5 integrand -> machine precision).
  fn.area = (tA: number, tB: number): number | undefined => {
    if (table === null) table = build();
    if (table === false || !(span !== 0)) return undefined;
    if (tA === tB) return 0;
    const fA = (tA - t0) / span, fB = (tB - t0) / span;
    if (fA === fB) return 0;
    const sign = fB > fA ? 1 : -1;
    const lo = Math.min(fA, fB), hi = Math.max(fA, fB);
    if (lo < -1e-12 || hi > 1 + 1e-12) return undefined;
    const fLo = lo < 0 ? 0 : lo, fHi = hi > 1 ? 1 : hi;
    const Farr = table.Farr, d = table.data, mask = table.exactMask;
    let a = 0, b = n;
    while (b - a > 1) { const m = (a + b) >> 1; if (Farr[m] <= fLo) a = m; else b = m; }
    let sum = 0;
    for (; a < n; a++) {
      const fa = Farr[a];
      if (fa >= fHi) break;
      if (mask && mask[a]) return undefined;
      const fb = Farr[a + 1], h = fb - fa;
      if (!(h > 0)) continue;
      const u0 = fLo > fa ? (fLo - fa) / h : 0;
      const u1 = fHi < fb ? (fHi - fa) / h : 1;
      const du = u1 - u0;
      if (!(du > 0)) continue;
      const H = h * span, oa = a * 6, ob = oa + 6;
      const x0 = d[oa], y0 = d[oa + 1], rx0 = d[oa + 4] * H, ry0 = d[oa + 5] * H;
      const x1 = d[ob], y1 = d[ob + 1], lx1 = d[ob + 2] * H, ly1 = d[ob + 3] * H;
      for (let gi = 0; gi < 3; gi++) {
        const u = u0 + du * _GL3_X[gi], u2 = u * u, u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
        const g00 = 6 * u2 - 6 * u, g10 = 3 * u2 - 4 * u + 1, g01 = -6 * u2 + 6 * u, g11 = 3 * u2 - 2 * u;
        const px = x0 * h00 + rx0 * h10 + x1 * h01 + lx1 * h11;
        const py = y0 * h00 + ry0 * h10 + y1 * h01 + ly1 * h11;
        const dx = x0 * g00 + rx0 * g10 + x1 * g01 + lx1 * g11;
        const dy = y0 * g00 + ry0 * g10 + y1 * g01 + ly1 * g11;
        sum += 0.5 * (px * dy - py * dx) * du * _GL3_W[gi];
      }
    }
    return sign * sum;
  };
  return fn;
}
/** Whether F[i - 2] < F[i - 1] < F[i] with a bounded step ratio safe for linear Newton warm-start. */
function idxStepOk(F: readonly number[], i: number): boolean {
  const prev = F[i - 1] - F[i - 2], cur = F[i] - F[i - 1];
  return prev > 1e-12 && cur > 0 && cur <= 4 * prev;
}
/**
 * The sample fractions F (with `isBreak` alongside), each interval where the curve passes nearer a pole than twice its
 * length cut in up to 64, so the pieces there are a quarter of the way to the pole at most. Not where it reaches the pole
 * (within 1e-6 of the surface's size): the pole's parameter is the free one's limit there (D235), and samples beside it
 * would each take whatever u the projection settles on.
 */
function nearPoles(F: number[], isBreak: boolean[], poles: readonly { point: P3 }[], at3: (x: number) => P3, t0: number, span: number, size: number): void {
  const out: number[] = [], brk: boolean[] = [];
  const minPole = 1e-6 * (size + 1), minPole2 = minPole * minPole;
  let P0 = at3(t0 + span * F[0]);
  let anySubdiv = false;
  for (let i = 0; i + 1 < F.length; i++) {
    out.push(F[i]); brk.push(isBreak[i]);
    const P1 = at3(t0 + span * F[i + 1]);
    const sdx = P1[0] - P0[0], sdy = P1[1] - P0[1], sdz = P1[2] - P0[2];
    const seg2 = sdx * sdx + sdy * sdy + sdz * sdz;
    const thresh2 = 4 * seg2;
    let d2 = Infinity;
    for (let pi = 0; pi < poles.length; pi++) {
      const op = poles[pi].point;
      let dx = P0[0] - op[0], dy = P0[1] - op[1], dz = P0[2] - op[2];
      let v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
      dx = P1[0] - op[0]; dy = P1[1] - op[1]; dz = P1[2] - op[2];
      v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
    }
    // Only evaluate midpoint if endpoints are within 3*seg of a pole (conservative triangle inequality bound).
    if (d2 < 9 * seg2) {
      const Pm = at3(t0 + span * (F[i] + F[i + 1]) * 0.5);
      for (let pi = 0; pi < poles.length; pi++) {
        const op = poles[pi].point;
        const dx = Pm[0] - op[0], dy = Pm[1] - op[1], dz = Pm[2] - op[2];
        const v = dx * dx + dy * dy + dz * dz; if (v < d2) d2 = v;
      }
    }
    if (d2 < thresh2 && d2 > minPole2) {
      const m = Math.min(64, Math.ceil(4 * Math.sqrt(seg2 / d2)));
      for (let j = 1; j < m; j++) { out.push(F[i] + (F[i + 1] - F[i]) * j / m); brk.push(false); }
      anySubdiv = true;
    }
    P0 = P1;
  }
  if (!anySubdiv) return;
  out.push(F[F.length - 1]); brk.push(isBreak[isBreak.length - 1]);
  F.length = 0; appendAll(F, out); isBreak.length = 0; appendAll(isBreak, brk);
}
/** A curve's domain map, remembered per parameter (each one costs a surface projection on a general surface). */
function memo(g: (x: number) => XY): (x: number) => XY {
  const seen = new Map<number, XY>();
  return x => { let r = seen.get(x); if (!r) { r = g(x); if (seen.size < 1 << 16) seen.set(x, r); } return r; };
}
// One direct-mapped cache shared by every curve's analytic domain map (a pure function of the parameter): a slot holds
// the curve's id, the parameter and the point. A fixed size, unlike a Map a curve, so a long Boolean keeps no millions
// of entries alive; a slot taken by another (curve, parameter) only costs a recomputation of the same value.
const CACHE_BITS = 18, cacheX = new Float64Array(1 << CACHE_BITS), cacheId = new Int32Array(1 << CACHE_BITS), cacheP: (XY | undefined)[] = new Array(1 << CACHE_BITS);
const bitsF = new Float64Array(1), bitsU = new Uint32Array(bitsF.buffer);
let cacheNext = 0;
/** g remembered in the shared cache (g pure: a recomputation gives the same point), with zero-alloc `.into`. */
export function cached(g: (x: number) => XY): CurveEval2 {
  const id = cacheNext = cacheNext === 0x7fffffff ? 1 : cacheNext + 1;
  const idMix = Math.imul(id, 0xc2b2ae35);
  const fn = ((x: number): XY => {
    bitsF[0] = x;
    const i = Math.imul(bitsU[0] ^ Math.imul(bitsU[1], 0x85ebca6b) ^ idMix, 0x9e3779b1) >>> (32 - CACHE_BITS);
    if (cacheId[i] === id && cacheX[i] === x) return cacheP[i]!;
    const r = g(x); cacheId[i] = id; cacheX[i] = x; cacheP[i] = r; return r;
  }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
  fn.into = (x, out) => {
    bitsF[0] = x;
    const i = Math.imul(bitsU[0] ^ Math.imul(bitsU[1], 0x85ebca6b) ^ idMix, 0x9e3779b1) >>> (32 - CACHE_BITS);
    let r: XY;
    if (cacheId[i] === id && cacheX[i] === x) { r = cacheP[i]!; }
    else { r = g(x); cacheId[i] = id; cacheX[i] = x; cacheP[i] = r; }
    out[0] = r[0]; out[1] = r[1];
  };
  return fn;
}
/** A 2D segment of a face's domain as a 3D curve. */
export function curve3Of(f: { surf: Surf }, g: CurveSegment2, tol = 1e-6): Curve3 {
  const s = f.surf;
  if (g.kind === 'curve') { const src = g.src as ((t: number) => P3) | undefined, curve = (g as { srcCurve?: Curve }).srcCurve; return { kind: 'param', at: src ?? (x => to3(f, g.f(x))), t0: g.t0, t1: g.t1, ...(src && (g as { exact?: boolean }).exact ? { exact: true } : {}), ...(src && curve ? { src: curve } : {}) }; }
  if (s.kind === 'nurbs') { const seg = g; return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 }; }
  if (s.kind === 'plane') {
    if (g.kind === 'line') return { kind: 'line', p: to3(f, g.a), q: to3(f, g.b) };
    return { kind: 'arc', c: to3(f, g.c), n: scale(s.n, Math.sign(g.sweep)), r: g.r, u: unit(addScaled(scale(s.e1, Math.cos(g.t0)), s.e2, Math.sin(g.t0))), sweep: Math.abs(g.sweep) };
  }
  if (g.kind !== 'line') {
    const seg = g;
    return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 };
  }
  const du = Math.abs(g.b[0] - g.a[0]), dv = Math.abs(g.b[1] - g.a[1]);
  const minor = Math.min(du, dv);
  // Any oblique/helical cylinder (U, V) line segment whose minor delta exceeds modeling tolerance stays
  // an exact parametric helix on the cylinder wall instead of collapsing to a constant-Z arc or constant-U line.
  const collapseTol = resolveCollapseTolerance(tol, s.r, 1e-9);
  if (minor > collapseTol) {
    const seg = g;
    return { kind: 'param', at: x => to3(f, segAtAny(seg, x)), t0: 0, t1: 1 };
  }
  // Cylinder boundaries are horizontal (cross-section arcs) or vertical (generators) in (U, V); vertices
  // merged within tolerance can tilt them slightly, so the dominant direction decides.
  if (du > dv) {
    const th0 = g.a[0] / (s.s * s.r), th1 = g.b[0] / (s.s * s.r), c = addScaled(s.c, s.a, (g.a[1] + g.b[1]) / 2);
    return { kind: 'arc', c, n: scale(s.a, Math.sign(th1 - th0)), r: s.r, u: unit(addScaled(scale(s.e1, Math.cos(th0)), s.e2, Math.sin(th0))), sweep: Math.abs(th1 - th0) };
  }
  const u = (g.a[0] + g.b[0]) / 2;
  return { kind: 'line', p: to3(f, [u, g.a[1]]), q: to3(f, [u, g.b[1]]) };
}

/** Cached analytic surface, AABB, area sign, volume/length integrals, and interior key for untouched frozen faces across Boolean chains. */
export interface FrozenFaceMeta {
  readonly tol: number;
  readonly exactDomainMap: boolean;
  readonly surf: Surf;
  readonly initRef?: number;
  readonly seamRef?: number;
  readonly min: P3;
  readonly max: P3;
  nonZeroArea?: boolean;
  key?: P3;
  cylSpan?: [number, number];
  signedVol?: number;
  regLen?: number;
  keepsLoopsExactFalse?: boolean;
  keepsLoopsExactTrue?: boolean;
}
export const frozenFaceCache = new WeakMap<BrepFaceRecord, FrozenFaceMeta>();
function cloneCachedSurf(meta: FrozenFaceMeta, face: BrepFaceRecord): Surf {
  const s = meta.surf;
  if (s.kind === 'plane') return s;
  if (s.kind === 'cylinder') {
    const targetRef = meta.seamRef ?? meta.initRef!;
    if (s.ref === targetRef && !s.mappedChord) return s;
    return { kind: 'cylinder', ...(s.mappedChord ? { mappedChord: true } : {}), c: s.c, a: s.a, e1: s.e1, e2: s.e2, r: s.r, s: s.s, ref: targetRef };
  }
  return {
    kind: 'nurbs', S: surfaceOfFace(face, 'analytic Boolean'), ev: s.ev,
    ...(s.evInto ? { evInto: s.evInto } : {}),
    get d1Into() { return s.d1Into; },
    ...(s.rev !== undefined ? { rev: s.rev } : {}),
    ku: s.ku, kv: s.kv, U: s.U, V: s.V, sense: s.sense,
    last: { p: [(s.U[0] + s.U[1]) / 2, (s.V[0] + s.V[1]) / 2] },
    size: s.size, poles: s.poles, hullMin: s.hullMin, hullMax: s.hullMax,
    ...(meta.exactDomainMap ? { exactDomainMap: true } : {}),
    get grid() { return s.grid; },
  };
}
function cloneFrozenMeta(prev: FrozenFaceMeta): FrozenFaceMeta {
  return {
    tol: prev.tol,
    exactDomainMap: prev.exactDomainMap,
    surf: prev.surf,
    ...(prev.initRef === undefined ? {} : { initRef: prev.initRef }),
    ...(prev.seamRef === undefined ? {} : { seamRef: prev.seamRef }),
    min: prev.min,
    max: prev.max,
    ...(prev.nonZeroArea === undefined ? {} : { nonZeroArea: prev.nonZeroArea }),
    ...(prev.key === undefined ? {} : { key: prev.key }),
    ...(prev.cylSpan === undefined ? {} : { cylSpan: prev.cylSpan }),
    ...(prev.signedVol === undefined ? {} : { signedVol: prev.signedVol }),
    ...(prev.regLen === undefined ? {} : { regLen: prev.regLen }),
    ...(prev.keepsLoopsExactFalse === undefined ? {} : { keepsLoopsExactFalse: prev.keepsLoopsExactFalse }),
    ...(prev.keepsLoopsExactTrue === undefined ? {} : { keepsLoopsExactTrue: prev.keepsLoopsExactTrue }),
  };
}
export function propagateFrozenFaceCache(
  result: Brep,
  frozenAt: readonly (FrozenFace | null)[],
  bodies: readonly { outer: { members: readonly number[] }; cavities: readonly { members: readonly number[] }[] }[],
  tol: number,
): void {
  let at = 0;
  for (let b = 0; b < bodies.length; b++) {
    const bd = bodies[b];
    for (let si = 0; si <= bd.cavities.length; si++) {
      const members = (si === 0 ? bd.outer : bd.cavities[si - 1]).members;
      for (let mi = 0; mi < members.length; mi++) {
        const pi = members[mi], outFace = result.faces[at++], z = frozenAt[pi];
        if (!z || !outFace) continue;
        const prev = frozenFaceCache.get(z.face);
        if (!prev || prev.tol !== tol) continue;
        frozenFaceCache.set(outFace, prev.surf.kind === 'cylinder' && prev.surf.mappedChord ? cloneFrozenMeta(prev) : prev);
      }
    }
  }
}

class LazyGFace {
  readonly solid: 0 | 1;
  readonly surf: Surf;
  readonly out: 1 | -1 = 1;
  readonly min: P3;
  readonly max: P3;
  cuts: CurveSegment2[] = [];
  readonly id: string;
  readonly srcIdx?: number;
  readonly name?: string;
  readonly analytic?: AnalyticSurfaceDescriptor;
  readonly nativeRulings?: readonly Curve[];
  readonly rawEdges3?: readonly Curve3[];
  private readonly _buildRegion: () => CurveRegion2;
  private _region: CurveRegion2 | null = null;
  constructor(
    solid: 0 | 1, surf: Surf, buildRegion: () => CurveRegion2, min: P3, max: P3,
    id: string, name: string | undefined, nativeRulings: readonly Curve[],
    analytic?: AnalyticSurfaceDescriptor, rawEdges3?: readonly Curve3[], srcIdx?: number,
  ) {
    this.solid = solid;
    this.surf = surf;
    this.min = min;
    this.max = max;
    this.id = id;
    this._buildRegion = buildRegion;
    if (srcIdx !== undefined) this.srcIdx = srcIdx;
    if (name !== undefined) this.name = name;
    if (analytic !== undefined) this.analytic = analytic;
    if (nativeRulings.length) this.nativeRulings = nativeRulings;
    if (rawEdges3?.length) this.rawEdges3 = rawEdges3;
  }
  get region(): CurveRegion2 {
    return this._region ?? (this._region = this._buildRegion());
  }
}

function makeLazyGFace(
  solid: 0 | 1, surf: Surf, buildRegion: () => CurveRegion2, min: P3, max: P3,
  id: string, name: string | undefined, nativeRulings: readonly Curve[],
  analytic?: AnalyticSurfaceDescriptor, rawEdges3?: readonly Curve3[], srcIdx?: number,
): GFace {
  return new LazyGFace(solid, surf, buildRegion, min, max, id, name, nativeRulings, analytic, rawEdges3, srcIdx) as unknown as GFace;
}

export interface UntouchedHoleLoopOrigin {
  readonly brep: Brep;
  readonly coedges?: readonly Brep['coedges'][number][];
  readonly edgeIndices?: Int32Array;
  readonly pre?: PreindexedBrepTopology;
  readonly coedgeStart?: number;
  readonly coedgeLen?: number;
}
const _holeLoopOriginCache = new WeakMap<readonly CurveSegment2[], UntouchedHoleLoopOrigin>();
export function getUntouchedHoleLoopOrigin(ring: readonly CurveSegment2[]): UntouchedHoleLoopOrigin | undefined {
  return _holeLoopOriginCache.get(ring);
}

interface CachedPlanarHoleRing {
  readonly tol: number;
  readonly o0: number; readonly o1: number; readonly o2: number;
  readonly e10: number; readonly e11: number; readonly e12: number;
  readonly e20: number; readonly e21: number; readonly e22: number;
  readonly n0: number; readonly n1: number; readonly n2: number;
  readonly cpRefs: readonly Curve['controlPoints'][];
  readonly knotRefs: readonly (readonly number[])[];
  readonly weightRefs: readonly (readonly number[])[];
  readonly degrees: readonly number[];
  readonly senses: readonly ('forward' | 'reversed')[];
  readonly ring: readonly CurveSegment2[];
}
const _planarHoleRingCache = new WeakMap<Curve['controlPoints'], [CachedPlanarHoleRing, CachedPlanarHoleRing | null]>();

export function facesOf(brep: Brep, solid: 0 | 1, tol: number, exactDomainMap = false): GFace[] {
  const pre = getPreindexedBrepTopology(brep);
  const usePre = Boolean(pre?.allBackpointersAndLoopsValid);
  const cm = usePre ? null : cachedBrepEntityMaps(brep);
  const nativeSource = brep.source.family === 'sweep-curve';
  const owners = nativeSource ? new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face] as const))) : undefined;
  const roundoff = nativeSource ? 512 * Number.EPSILON * Math.max(1, geometryScaleMM(brep.vertices.map(vertex => vertex.point))) : 0;
  // Each edge is shared by two faces: parse its domain, endpoints, and circle fit once per edge.
  const edgePairArr = usePre ? new Array<{ fwd: Curve3; rev: Curve3 } | undefined>(brep.edges.length) : null;
  const edgeCache = usePre ? null : new Map<string, { fwd: Curve3; rev: Curve3 }>();
  const edgeCurve3ByIdx = (ei: number, forward: boolean): Curve3 => {
    let pair = edgePairArr![ei];
    if (!pair) {
      pair = cachedCurve3Pair(brep.edges[ei].curve);
      edgePairArr![ei] = pair;
    }
    return forward ? pair.fwd : pair.rev;
  };
  const edgeCurve3ById = (edgeId: string, forward: boolean): Curve3 => {
    let pair = edgeCache!.get(edgeId);
    if (!pair) {
      pair = cachedCurve3Pair(cm!.edges.get(edgeId)!.curve);
      edgeCache!.set(edgeId, pair);
    }
    return forward ? pair.fwd : pair.rev;
  };
  return brep.faces.map((face, srcIdx) => {
    const cachedMeta = frozenFaceCache.get(face);
    const cacheHit = cachedMeta && cachedMeta.tol === tol && cachedMeta.exactDomainMap === exactDomainMap ? cachedMeta : undefined;
    const surf = cacheHit ? cloneCachedSurf(cacheHit, face) : surfaceOf(face, tol, true), g = { surf };
    const initRef = !cacheHit && surf.kind === 'cylinder' ? surf.ref : undefined;
    if (!cacheHit && surf.kind === 'nurbs' && exactDomainMap) surf.exactDomainMap = true;
    let cachedOrdIdx: Int32Array | null = null;
    const getOrderedLoopIndices = (): Int32Array => {
      if (cachedOrdIdx) return cachedOrdIdx;
      const ls = pre!.fLoopStart[srcIdx], ll = pre!.fLoopLen[srcIdx];
      const out = new Int32Array(ll);
      if (ll === 1 || brep.loops[ls].kind === 'outer') {
        for (let k = 0; k < ll; k++) out[k] = ls + k;
      } else {
        let outerLi = ls;
        for (let k = 1; k < ll; k++) {
          if (brep.loops[ls + k].kind === 'outer') { outerLi = ls + k; break; }
        }
        out[0] = outerLi;
        let w = 1;
        for (let k = 0; k < ll; k++) {
          const idx = ls + k;
          if (idx !== outerLi) out[w++] = idx;
        }
      }
      cachedOrdIdx = out;
      return out;
    };
    let cachedOrdered: string[] | null = null;
    const getOrdered = (): readonly string[] => {
      if (cachedOrdered) return cachedOrdered;
      if (usePre) {
        const ordIdx = getOrderedLoopIndices();
        cachedOrdered = new Array(ordIdx.length);
        for (let k = 0; k < ordIdx.length; k++) cachedOrdered[k] = brep.loops[ordIdx[k]].id;
        return cachedOrdered;
      }
      const loops = cm!.loops;
      if (face.loops.length === 1) {
        cachedOrdered = [face.loops[0]];
      } else {
        const outer = face.loops.find(l => loops.get(l)!.kind === 'outer')!;
        cachedOrdered = [outer, ...face.loops.filter(l => l !== outer)];
      }
      return cachedOrdered;
    };
    // A full-turn wall uses its seam (a generator) twice. Its domain is centred opposite the seam, so the
    // seam lies on both domain edges: the coedge going up (V increasing) on the right, down on the left
    // (loops run counter-clockwise in the domain), and curves leaving the seam start on the side they run into.
    let cachedSeam: Set<string> | null = null;
    const getSeam = (): Set<string> => {
      if (cachedSeam) return cachedSeam;
      cachedSeam = new Set<string>();
      if (surf.kind === 'cylinder') {
        if (usePre) {
          const ordIdx = getOrderedLoopIndices();
          for (let li = 0; li < ordIdx.length; li++) {
            const loopIdx = ordIdx[li];
            const cs = pre!.lCoedgeStart[loopIdx], cl = pre!.lCoedgeLen[loopIdx];
            for (let a = 0; a < cl; a++) {
              const ea = pre!.cEdgeIdx[cs + a];
              for (let b = a + 1; b < cl; b++) {
                if (pre!.cEdgeIdx[cs + b] === ea) {
                  cachedSeam.add(brep.edges[ea].id);
                  break;
                }
              }
            }
          }
        } else {
          const { loops, coedges } = cm!;
          for (const lid of getOrdered()) {
            const used = loops.get(lid)!.coedges.map(cid => coedges.get(cid)!.edge);
            for (const e of used) if (used.indexOf(e) !== used.lastIndexOf(e)) cachedSeam.add(e);
          }
        }
      }
      return cachedSeam;
    };
    if (!cacheHit && surf.kind === 'cylinder') {
      const seam = getSeam();
      if (seam.size) {
        const seamId = [...seam][0];
        const e = usePre ? brep.edges.find(ed => ed.id === seamId)! : cm!.edges.get(seamId)!;
        const d = sub(evaluateCurve(e.curve, curveDomain(e.curve)[0]), surf.c);
        surf.ref = Math.atan2(dot(d, surf.e2), dot(d, surf.e1)) + Math.PI;
      }
    }
    const seamRef = !cacheHit && surf.kind === 'cylinder' ? surf.ref : undefined;
    let min: P3, max: P3;
    if (cacheHit) {
      min = cacheHit.min;
      max = cacheHit.max;
    } else {
      min = [Infinity, Infinity, Infinity];
      max = [-Infinity, -Infinity, -Infinity];
      if (usePre) {
        const ordIdx = getOrderedLoopIndices();
        // By convex-hull containment on a flat plane, outer-loop NURBS control points bound the entire trimmed planar face.
        const boundLoopLimit = surf.kind === 'plane' && ordIdx.length > 0 ? 1 : ordIdx.length;
        for (let li = 0; li < boundLoopLimit; li++) {
          const loopIdx = ordIdx[li];
          const cs = pre!.lCoedgeStart[loopIdx], cl = pre!.lCoedgeLen[loopIdx];
          for (let ci = 0; ci < cl; ci++) {
            const cps = brep.edges[pre!.cEdgeIdx[cs + ci]].curve.controlPoints;
            for (let pi = 0; pi < cps.length; pi++) {
              const p = cps[pi];
              if (p[0] < min[0]) min[0] = p[0]; if (p[0] > max[0]) max[0] = p[0];
              if (p[1] < min[1]) min[1] = p[1]; if (p[1] > max[1]) max[1] = p[1];
              if (p[2] < min[2]) min[2] = p[2]; if (p[2] > max[2]) max[2] = p[2];
            }
          }
        }
      } else {
        const { loops, coedges, edges } = cm!;
        const ord = getOrdered();
        const boundLoopLimit = surf.kind === 'plane' && ord.length > 0 ? 1 : ord.length;
        for (let li = 0; li < boundLoopLimit; li++) {
          const lid = ord[li];
          for (const cid of loops.get(lid)!.coedges) {
            for (const p of edges.get(coedges.get(cid)!.edge)!.curve.controlPoints) {
              for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
            }
          }
        }
      }
      // A general patch bulges past its edges (a hemisphere bounded by two meridians in one plane): its
      // control net bounds it.
      if (surf.kind === 'nurbs') for (const row of surfaceOfFace(face).controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
      frozenFaceCache.set(face, {
        tol,
        exactDomainMap,
        surf,
        ...(initRef === undefined ? {} : { initRef }),
        ...(seamRef === undefined ? {} : { seamRef }),
        min,
        max,
      });
    }
    let cachedRawLoops: { k: Curve3; edge: string }[][] | null = null;
    const getRawLoops = () => {
      if (cachedRawLoops) return cachedRawLoops;
      if (usePre) {
        const ordIdx = getOrderedLoopIndices();
        cachedRawLoops = new Array(ordIdx.length);
        for (let li = 0; li < ordIdx.length; li++) {
          const loopIdx = ordIdx[li];
          const cs = pre!.lCoedgeStart[loopIdx], cl = pre!.lCoedgeLen[loopIdx];
          const row: { k: Curve3; edge: string }[] = new Array(cl);
          for (let ci = 0; ci < cl; ci++) {
            const c = brep.coedges[cs + ci], ei = pre!.cEdgeIdx[cs + ci];
            row[ci] = { k: edgeCurve3ByIdx(ei, isForward(c)), edge: c.edge };
          }
          cachedRawLoops[li] = row;
        }
        return cachedRawLoops;
      }
      const { loops, coedges } = cm!;
      cachedRawLoops = getOrdered().map(lid =>
        loops.get(lid)!.coedges.map(cid => {
          const c = coedges.get(cid)!;
          return { k: edgeCurve3ById(c.edge, isForward(c)), edge: c.edge };
        }),
      );
      return cachedRawLoops;
    };
    let rawEdges3: Curve3[] | undefined;
    if (surf.kind === 'nurbs') {
      const rl = getRawLoops();
      rawEdges3 = [];
      for (let li = 0; li < rl.length; li++) {
        const loop = rl[li];
        for (let ci = 0; ci < loop.length; ci++) rawEdges3.push(loop[ci].k);
      }
    }
    const buildRegion = (): CurveRegion2 => {
      const seam = getSeam();
      const window = surf.kind === 'cylinder' ? [surf.s * surf.r * (surf.ref - Math.PI), surf.s * surf.r * (surf.ref + Math.PI)].sort((a, b) => a - b) : [0, 0];
      const onSeam = (u: number) => seam.size > 0 && (Math.abs(u - window[0]) <= tol || Math.abs(u - window[1]) <= tol);
      const map = (k: Curve3, edge: string): CurveSegment2 => {
        const g2 = curve2(g, k, tol);
        if (!seam.size) return g2;
        if (seam.has(edge) && g2.kind === 'line') { const u = g2.b[1] > g2.a[1] ? window[1] : window[0]; return { ...g2, a: [u, g2.a[1]], b: [u, g2.b[1]] }; }
        if (g2.kind === 'line' && onSeam(g2.a[0]) && (g2.b[0] < window[0] - tol || g2.b[0] > window[1] + tol)) {
          const shift = g2.b[0] > window[1] ? -(window[1] - window[0]) : window[1] - window[0];
          return { ...g2, a: [g2.a[0] + shift, g2.a[1]], b: [g2.b[0] + shift, g2.b[1]] };
        }
        if (g2.kind === 'arc') {
          const mid = segAtAny(g2, 0.5), W = window[1] - window[0];
          if (mid[0] < window[0] - tol || mid[0] > window[1] + tol) {
            const shift = Math.round(((window[0] + window[1]) * 0.5 - mid[0]) / W) * W;
            return shift ? { ...g2, c: [g2.c[0] + shift, g2.c[1]] } : g2;
          }
          return g2;
        }
        if (g2.kind === 'curve') {
          // Points on the seam take the side of their neighbours along the curve (using normalized fraction so reversed spans step inward).
          const f0 = g2.f, span = g2.t1 - g2.t0;
          return { ...g2, f: t => { const q = f0(t); if (!onSeam(q[0])) return q; const frac = span !== 0 ? (t - g2.t0) / span : 0; const n = f0(t + (frac < 0.5 ? 1 : -1) * 1e-4 * span); return [Math.abs(n[0] - window[0]) < Math.abs(n[0] - window[1]) ? window[0] : window[1], q[1]]; } };
        }
        return g2;
      };
      if (usePre && surf.kind === 'plane') {
        const ordIdx = getOrderedLoopIndices();
        const outerLoopIdx = ordIdx[0];
        const ocs = pre!.lCoedgeStart[outerLoopIdx], ocl = pre!.lCoedgeLen[outerLoopIdx];
        const outerRing: CurveSegment2[] = new Array(ocl);
        for (let ci = 0; ci < ocl; ci++) {
          const c = brep.coedges[ocs + ci], ei = pre!.cEdgeIdx[ocs + ci];
          outerRing[ci] = curve2(g, edgeCurve3ByIdx(ei, isForward(c)), tol);
        }
        const nHoles = ordIdx.length - 1;
        const holes: (readonly CurveSegment2[])[] = new Array(nHoles);
        for (let hi = 0; hi < nHoles; hi++) {
          const hLoopIdx = ordIdx[hi + 1];
          const cs = pre!.lCoedgeStart[hLoopIdx], cl = pre!.lCoedgeLen[hLoopIdx];
          let holeRing: readonly CurveSegment2[] | undefined;
          if (cl > 0) {
            const firstCp = brep.edges[pre!.cEdgeIdx[cs]].curve.controlPoints;
            const pairSlots = _planarHoleRingCache.get(firstCp);
            const matchesSlot = (slot: CachedPlanarHoleRing | null | undefined): boolean => {
              if (
                !slot ||
                slot.tol !== tol ||
                slot.cpRefs.length !== cl ||
                slot.o0 !== surf.o[0] || slot.o1 !== surf.o[1] || slot.o2 !== surf.o[2] ||
                slot.e10 !== surf.e1[0] || slot.e11 !== surf.e1[1] || slot.e12 !== surf.e1[2] ||
                slot.e20 !== surf.e2[0] || slot.e21 !== surf.e2[1] || slot.e22 !== surf.e2[2] ||
                slot.n0 !== surf.n[0] || slot.n1 !== surf.n[1] || slot.n2 !== surf.n[2]
              ) {
                return false;
              }
              for (let ci = 0; ci < cl; ci++) {
                const c = brep.coedges[cs + ci], cv = brep.edges[pre!.cEdgeIdx[cs + ci]].curve;
                if (
                  slot.cpRefs[ci] !== cv.controlPoints ||
                  slot.knotRefs[ci] !== cv.knots ||
                  slot.weightRefs[ci] !== cv.weights ||
                  slot.degrees[ci] !== cv.degree ||
                  slot.senses[ci] !== c.sense
                ) {
                  return false;
                }
              }
              return true;
            };
            if (pairSlots) {
              if (matchesSlot(pairSlots[0])) holeRing = pairSlots[0].ring;
              else if (matchesSlot(pairSlots[1])) holeRing = pairSlots[1]!.ring;
            }
            if (!holeRing) {
              const built: CurveSegment2[] = new Array(cl);
              const cpRefs: Curve['controlPoints'][] = new Array(cl);
              const knotRefs: (readonly number[])[] = new Array(cl);
              const weightRefs: (readonly number[])[] = new Array(cl);
              const degrees: number[] = new Array(cl);
              const senses: ('forward' | 'reversed')[] = new Array(cl);
              for (let ci = 0; ci < cl; ci++) {
                const c = brep.coedges[cs + ci], ei = pre!.cEdgeIdx[cs + ci], cv = brep.edges[ei].curve;
                built[ci] = curve2(g, edgeCurve3ByIdx(ei, isForward(c)), tol);
                cpRefs[ci] = cv.controlPoints;
                knotRefs[ci] = cv.knots;
                weightRefs[ci] = cv.weights;
                degrees[ci] = cv.degree;
                senses[ci] = c.sense;
              }
              holeRing = built;
              const newSlot: CachedPlanarHoleRing = {
                tol,
                o0: surf.o[0], o1: surf.o[1], o2: surf.o[2],
                e10: surf.e1[0], e11: surf.e1[1], e12: surf.e1[2],
                e20: surf.e2[0], e21: surf.e2[1], e22: surf.e2[2],
                n0: surf.n[0], n1: surf.n[1], n2: surf.n[2],
                cpRefs, knotRefs, weightRefs, degrees, senses,
                ring: holeRing,
              };
              _planarHoleRingCache.set(firstCp, pairSlots ? [newSlot, pairSlots[0]] : [newSlot, null]);
            }
          } else {
            holeRing = [];
          }
          holes[hi] = holeRing;
          _holeLoopOriginCache.set(holeRing, { brep, pre: pre!, coedgeStart: cs, coedgeLen: cl });
        }
        return { outer: outerRing, holes };
      }
      let rings = getRawLoops().map(loop => loop.map(({ k, edge }) => map(k, edge)));
      // A loop through a pole jumps along that side of the domain: the side joins the two ends.
      if (surf.kind === 'nurbs' && surf.poles.length) rings = rings.map(ring => ring.flatMap((seg, i) => {
        const a = segAtAny(seg, 1), b = segAtAny(ring[(i + 1) % ring.length], 0);
        return dist2(a, b) > tol ? [seg, lineSeg2(a, b)] : [seg];
      }));
      const holes = rings.slice(1);
      if (holes.length > 0 && !(surf.kind === 'nurbs' && surf.poles.length)) {
        if (usePre) {
          const ordIdx = getOrderedLoopIndices();
          for (let hi = 0; hi < holes.length; hi++) {
            const hLoopIdx = ordIdx[hi + 1];
            const cs = pre!.lCoedgeStart[hLoopIdx], cl = pre!.lCoedgeLen[hLoopIdx];
            _holeLoopOriginCache.set(holes[hi], { brep, pre: pre!, coedgeStart: cs, coedgeLen: cl });
          }
        } else {
          const { loops, coedges } = cm!;
          const ord = getOrdered();
          for (let hi = 0; hi < holes.length; hi++) {
            const coIds = loops.get(ord[hi + 1])!.coedges;
            const coList: Brep['coedges'][number][] = new Array(coIds.length);
            for (let ci = 0; ci < coIds.length; ci++) coList[ci] = coedges.get(coIds[ci])!;
            _holeLoopOriginCache.set(holes[hi], { brep, coedges: coList });
          }
        }
      }
      return { outer: rings[0], holes };
    };
    const nativeRulings = owners && (surf.kind === 'cylinder' || surf.kind === 'plane') && isNurbsFace(face)
      ? (() => {
        const rcm = cm ?? cachedBrepEntityMaps(brep);
        return getOrdered().flatMap(lid => rcm.loops.get(lid)!.coedges.flatMap(cid => {
          const use = rcm.coedges.get(cid)!, edge = rcm.edges.get(use.edge)!, twin = use.twin ? rcm.coedges.get(use.twin) : undefined;
          const peer = twin ? owners.get(twin.loop) : undefined;
          return twin && peer?.surface.kind === 'surface'
            && (surf.kind === 'cylinder' || surfaceOf(peer, tol).kind === 'cylinder')
            && nativeRulingMatches(edge.curve, face.surface as Surface, use.pcurve, roundoff)
            && nativeRulingMatches(edge.curve, peer.surface, twin.pcurve, roundoff) ? [edge.curve] : [];
        }));
      })() : [];
    return makeLazyGFace(solid, surf, buildRegion, min, max, face.id, face.name === undefined ? undefined : cachedBaseName(face.name), nativeRulings, face.analytic, rawEdges3, srcIdx);
  });
}
export const inBox = (p: XY, box: readonly [XY, XY], tol: number) => p[0] >= box[0][0] - tol && p[0] <= box[1][0] + tol && p[1] >= box[0][1] - tol && p[1] <= box[1][1] + tol;
export const overlaps = (A: [number, number][], B: [number, number][]) => A.flatMap(([a0, a1]) => B.flatMap(([b0, b1]) => { const lo = Math.max(a0, b0), hi = Math.min(a1, b1); return hi > lo ? [[lo, hi] as [number, number]] : []; }));
export function nonManifoldContactDiagnostic(
  contactKind: 'tangent-surface-self-touch' | 'non-manifold-edge-pinch' | 'non-manifold-vertex-pinch',
  location?: readonly [number, number, number],
): KernelDiagnostic {
  return {
    diagnosticCode: 'NON_MANIFOLD_TANGENT_CONTACT',
    measured: 0,
    limit: 1e-6,
    unit: 'mm',
    ...(location ? { location } : {}),
    recoveryHint: 'Offset tool by >= 1e-6 mm to avoid zero-thickness contact.',
    context: { contactKind, minClearanceMM: 1e-6 },
  };
}
export class DegenerateRays extends BrepError { constructor() { super('GEOMETRY', 'analytic Boolean: every test ray was degenerate'); } }
export class StitchIncidenceError extends BrepError { constructor(detail: string, diagnostic?: KernelDiagnostic) { super('TOPOLOGY', detail, undefined, undefined, diagnostic); } }
export class Refused extends BrepError { constructor(detail: string, diagnostic?: KernelDiagnostic) { super('GEOMETRY', 'analytic Boolean: ' + detail, undefined, undefined, diagnostic); } }
/** A parametric curve that is a segment or a circular arc (to within `tol`), as one (exact domain maps, fast arrangements). */
export function exactly(k: Curve3, tol: number): Curve3 {
  if (k.kind !== 'param') return k;
  const a = paramAt(k, 0), m = paramAt(k, 0.5), b = paramAt(k, 1);
  const ab = sub(b, a), l = len(ab);
  let p4: P3 | undefined;
  let rest: (P3 | undefined)[] | undefined;
  const sampleAt = (i: number): P3 => {
    if (i === 0) return a;
    if (i === 8) return m;
    if (i === 16) return b;
    if (i === 4) return p4 ?? (p4 = paramAt(k, 0.25));
    if (!rest) rest = new Array<P3 | undefined>(17);
    let q = rest[i];
    if (!q) { q = paramAt(k, i / 16); rest[i] = q; }
    return q;
  };
  if (l > tol && len(cross(sub(m, a), ab)) / l <= tol) {
    const q4 = sampleAt(4);
    if (len(cross(sub(q4, a), ab)) / l <= tol) {
      let lineOk = true;
      for (let i = 1; i < 16; i++) {
        if (i === 4 || i === 8) continue;
        if (len(cross(sub(sampleAt(i), a), ab)) / l > tol) { lineOk = false; break; }
      }
      if (lineOk) return { kind: 'line', p: a, q: b };
    }
  }
  // The circle through its ends and middle (a closed curve through a quarter instead).
  // (Turning from the start through the middle to the end; a closed curve through its quarter to its middle — taken the
  // other way round, the turn of a whole circle came out reversed, D149.)
  const closed = dist(b, a) <= tol, u = closed ? sub(sampleAt(4), a) : sub(m, a), v = closed ? sub(m, a) : sub(b, a), n = cross(u, v), nn = lenSq(n);
  if (nn <= tol * tol * tol * tol) return k;
  const c = addScaled(a, addScaled(scale(cross(n, u), lenSq(v)), cross(v, n), lenSq(u)), 1 / (2 * nn)), r = dist(a, c);
  const N = unit(n);
  const onCircle = (p: P3): boolean => Math.abs(dist(p, c) - r) <= tol && Math.abs(dotSub(p, c, N)) <= tol;
  if (!onCircle(a) || !onCircle(m) || !onCircle(b) || !onCircle(sampleAt(4))) return k;
  for (let i = 1; i < 16; i++) {
    if (i === 4 || i === 8) continue;
    if (!onCircle(sampleAt(i))) return k;
  }
  // CCW about the normal from the start through the curve.
  const U = dir3(a, c), V = cross(N, U), ang = (p: P3) => { const d = sub(p, c); return Math.atan2(dot(d, V), dot(d, U)); };
  let sweep = ((ang(b) % TWO_PI) + TWO_PI) % TWO_PI; const mid = ((ang(m) % TWO_PI) + TWO_PI) % TWO_PI;
  if (sweep <= tol / r || mid > sweep) sweep = dist(b, a) <= tol ? TWO_PI : sweep;
  if (mid > sweep) return k;
  const arc: Curve3 = { kind: 'arc', c, n: N, r, u: U, sweep };
  // Its ends where the curve's are (a curve closing on itself only through its whole turn).
  if (dist(arcAt(arc, sweep), b) > tol || dist(arcAt(arc, sweep / 2), paramAt(k, 0.5)) > tol) return k;
  return arc;
}
/**
 * The distance from x to a face's surface, for a comparison with `limit`: when x is farther than `limit`
 * from a NURBS patch's control-point box (which holds the patch), that box distance is returned instead
 * (a lower bound, also past the limit) without inverting the point.
 */
export function offSurface(g: { surf: Surf }, x: P3, limit: number): number {
  const s = g.surf;
  if (s.kind === 'plane') return Math.abs(dot(s.n, sub(x, s.o)));
  if (s.kind === 'nurbs') {
    const dx = Math.max(s.hullMin[0] - x[0], 0, x[0] - s.hullMax[0]), dy = Math.max(s.hullMin[1] - x[1], 0, x[1] - s.hullMax[1]), dz = Math.max(s.hullMin[2] - x[2], 0, x[2] - s.hullMax[2]), out = Math.hypot(dx, dy, dz);
    if (out > limit) return out;
    const p = nurbsParam(s, x); return dist(s.ev(p[0], p[1]), x);
  }
  const d = sub(x, s.c); return Math.abs(dist(d, scale(s.a, dot(d, s.a))) - s.r);
}

// ---- classification --------------------------------------------------------------------------------
export type Where = 'in' | 'out' | 'same' | 'opposite';
export function buildFaceBvh(faces: readonly GFace[]): Bvh3 {
  return Bvh3.fromItems(faces, f => f);
}
export const _abP0 = new Float64Array(3);
export const _abP1 = new Float64Array(3);
export const _abP2 = new Float64Array(3);

// ---- the Boolean -------------------------------------------------------------------------------------
export interface Piece { face: GFace; region: CurveRegion2; out: 1 | -1; key: P3 }
type BooleanFaceSource = BooleanStrategyFaceSource;
/** Exhaustive possible sources, not an exact area attribution after coplanar/cylindrical merging. */
export interface BooleanFaceSourceSet { readonly sources: readonly BooleanFaceSource[]; readonly complete: boolean }
interface BooleanEdgeSourceOwner { readonly operand: 0 | 1; readonly edgeId: string }
/** The selected native carrier, in the returned edge's direction. This is not a coefficient-equality certificate:
 * pieceOf normalizes knots and replaces its end poles with stitched vertices. Consumers must verify that change. */
export interface BooleanEdgeSource {
  readonly curve: Curve;
  readonly t0: number;
  readonly t1: number;
  readonly owners: readonly BooleanEdgeSourceOwner[];
}
interface BooleanFaceSourceReceipt {
  readonly faceSources: ReadonlyMap<string, BooleanFaceSourceSet>;
  readonly complete: boolean;
  /** Partial: absent for fitted/reconstructed edges or a shortcut with no selected-carrier receipt. */
  readonly edgeSources?: ReadonlyMap<string, BooleanEdgeSource>;
}
export interface BooleanFaceSourceTrace {
  readonly inputs: WeakMap<GFace, BooleanFaceSourceSet>;
  readonly pieces: WeakMap<Piece, BooleanFaceSourceSet>;
  readonly results: WeakMap<Brep, BooleanFaceSourceReceipt>;
  readonly unknown: BooleanFaceSourceSet;
  /** Built only for an explicitly traced request. Curve identity, never a curve id or endpoint match. */
  readonly edgeOwners?: WeakMap<Curve, readonly BooleanEdgeSourceOwner[]>;
}
interface SourceShell { readonly members: readonly number[] }
interface SourceBody { readonly outer: SourceShell; readonly cavities: readonly SourceShell[] }
export function faceSourceTrace(a: Brep, b: Brep, withEdges = false): BooleanFaceSourceTrace {
  let _all: BooleanFaceSource[] | undefined;
  const unknown: BooleanFaceSourceSet = {
    complete: false,
    get sources() {
      if (!_all) {
        _all = new Array<BooleanFaceSource>(a.faces.length + b.faces.length);
        let w = 0;
        for (let i = 0; i < a.faces.length; i++) _all[w++] = { operand: 0, faceId: a.faces[i].id };
        for (let i = 0; i < b.faces.length; i++) _all[w++] = { operand: 1, faceId: b.faces[i].id };
      }
      return _all;
    },
  };
  const trace: BooleanFaceSourceTrace = { inputs: new WeakMap(), pieces: new WeakMap(), results: new WeakMap(), unknown };
  if (!withEdges) return trace;
  const edgeOwners = new WeakMap<Curve, BooleanEdgeSourceOwner[]>();
  for (const [operand, brep] of [[0, a], [1, b]] as const) for (const edge of brep.edges) {
    const owners = edgeOwners.get(edge.curve), owner = { operand, edgeId: edge.id };
    if (owners) owners.push(owner); else edgeOwners.set(edge.curve, [owner]);
  }
  return { ...trace, edgeOwners };
}
export function registerFaceSources(faces: readonly GFace[], trace: BooleanFaceSourceTrace): void {
  for (const face of faces) trace.inputs.set(face, { sources: [{ operand: face.solid, faceId: face.id }], complete: true });
}
export function sourcesOfPiece(piece: Piece, trace: BooleanFaceSourceTrace): BooleanFaceSourceSet {
  // Every new Piece must inherit a receipt explicitly; shared GFace identity alone does not prove provenance.
  return trace.pieces.get(piece) ?? trace.unknown;
}
export function sourcesOfCluster(group: readonly Piece[], cluster: readonly number[], trace: BooleanFaceSourceTrace): BooleanFaceSourceSet {
  const sources: BooleanFaceSource[] = [], a = new Set<string>(), b = new Set<string>();
  let complete = true;
  for (const index of cluster) {
    const set = sourcesOfPiece(group[index], trace);
    if (!set.complete) complete = false;
    for (const source of set.sources) {
      const seen = source.operand === 0 ? a : b;
      if (seen.has(source.faceId)) continue;
      seen.add(source.faceId); sources.push(source);
    }
  }
  return { sources, complete };
}
export function recordFaceSources(result: Brep, pieces: readonly Piece[], bodies: readonly SourceBody[], id: string, trace: BooleanFaceSourceTrace, edgeSources?: ReadonlyMap<string, BooleanEdgeSource>): void {
  let _built: { faceSources: Map<string, BooleanFaceSourceSet>; complete: boolean } | undefined;
  const materialize = () => {
    if (_built) return _built;
    const faceSources = new Map<string, BooleanFaceSourceSet>();
    let at = 0, complete = true;
    // Check the body/shell/face ids supplied to buildBrep as well as its visitation order.
    for (let body = 0; body < bodies.length; body++) {
      const group = bodies[body];
      for (let shell = 0; shell <= group.cavities.length; shell++) {
        const own = shell === 0 ? group.outer : group.cavities[shell - 1];
        for (const member of own.members) {
          const face = result.faces[at++], expected = `${id}_body${body}/s${shell}/f${member}`;
          const sources = face?.id === expected ? sourcesOfPiece(pieces[member], trace) : trace.unknown;
          if (!face || !sources.complete) complete = false;
          if (face) faceSources.set(face.id, sources);
        }
      }
    }
    if (at !== result.faces.length || faceSources.size !== result.faces.length) complete = false;
    for (const face of result.faces) if (!faceSources.has(face.id)) faceSources.set(face.id, trace.unknown);
    _built = { faceSources, complete };
    return _built;
  };
  trace.results.set(result, {
    get faceSources() { return materialize().faceSources; },
    get complete() { return materialize().complete; },
    ...(edgeSources ? { edgeSources } : {}),
  });
}
/** A post-stitch binding may change pcurves, but cannot transfer a carrier receipt to changed edge coefficients. */
export function unchangedEdgeSources(stitched: Brep, result: Brep, sources: ReadonlyMap<string, BooleanEdgeSource>): ReadonlyMap<string, BooleanEdgeSource> {
  const before = indexFieldById(stitched.edges, 'curve'), kept = new Map<string, BooleanEdgeSource>();
  for (const edge of result.edges) {
    const source = sources.get(edge.id), curve = before.get(edge.id), next = edge.curve;
    if (!source || !curve || curve.degree !== next.degree || curve.knots.length !== next.knots.length
      || curve.weights.length !== next.weights.length || curve.controlPoints.length !== next.controlPoints.length) continue;
    if (curve.knots.every((value, i) => Object.is(value, next.knots[i]))
      && curve.weights.every((value, i) => Object.is(value, next.weights[i]))
      && curve.controlPoints.every((point, i) => point.every((value, j) => Object.is(value, next.controlPoints[i][j])))) kept.set(edge.id, source);
  }
  return kept;
}
export type NonManifoldMode = 'refuse' | 'split' | 'keep';
/** A cut in the face's domain and the input curve it comes from (one curve's pieces must not cross each other). */
export interface SourcedCut { readonly seg: CurveSegment2; readonly source: number }
/**
 * A cut on a cylinder face in its domain's window: an end on the seam maps to either side of it, so a line takes the side
 * its middle has (moved whole by a turn), and a curve's points on the seam take their neighbours' side.
 */
export function intoWindow(f: GFace, g: CurveSegment2, tol: number): CurveSegment2 {
  const s = f.surf;
  if (s.kind !== 'cylinder') return g;
  const W = TWO_PI * s.r, w = [s.s * s.r * (s.ref - Math.PI), s.s * s.r * (s.ref + Math.PI)].sort((x, y) => x - y);
  if (g.kind === 'line') {
    const mid = segAtAny(g, 0.5), shift = Math.round((to2(f, to3(f, mid))[0] - mid[0]) / W) * W;
    return shift ? { ...g, a: [g.a[0] + shift, g.a[1]], b: [g.b[0] + shift, g.b[1]] } : g;
  }
  if (g.kind === 'arc') {
    const mid = segAtAny(g, 0.5), shift = Math.round((to2(f, to3(f, mid))[0] - mid[0]) / W) * W;
    return shift ? { ...g, c: [g.c[0] + shift, g.c[1]] } : g;
  }
  if (g.kind !== 'curve') return g;
  const f0 = g.f, t0 = g.t0, span = g.t1 - g.t0;
  return { ...g, f: (t: number): XY => {
    const q = f0(t); if (Math.abs(q[0] - w[0]) > tol && Math.abs(q[0] - w[1]) > tol) return q;
    const frac = span !== 0 ? (t - t0) / span : 0;
    const n = f0(t + (frac < 0.5 ? 1 : -1) * 1e-4 * span);
    return [Math.abs(n[0] - w[0]) < Math.abs(n[0] - w[1]) ? w[0] : w[1], q[1]];
  } };
}

// ---- stitching ---------------------------------------------------------------------------------------
export function hypotWithin3(dx: number, dy: number, dz: number, eps: number): boolean {
  if (dx === 0 && dy === 0 && dz === 0) return eps >= 0;
  const ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy, az = dz < 0 ? -dz : dz;
  if (ax > eps || ay > eps || az > eps) return false;
  if (eps > 1e-100 && eps < 1e100) {
    const d2 = dx * dx + dy * dy + dz * dz, eps2 = eps * eps;
    if (d2 < eps2 * 0.9999999999) return true;
    if (d2 > eps2 * 1.0000000001) return false;
  }
  return Math.hypot(dx, dy, dz) <= eps;
}
export class PointSet3 {
  readonly points: P3[] = []; private readonly grid = new Map<number, number[]>(); private readonly cell: number;
  constructor(readonly eps: number) { this.cell = eps * 16; }
  // (Integer cell hash avoids string allocations; adjacent cells never collide and distance ≤ eps rejects far collisions.
  // A neighbour cell is checked only when p lies within 2 eps of the shared wall.)
  private cellMatch(g: number[] | undefined, px: number, py: number, pz: number): number {
    if (!g) return -1;
    const P = this.points, eps = this.eps;
    for (let k = 0; k < g.length; k++) {
      const v = g[k], q = P[v];
      if (hypotWithin3(q[0] - px, q[1] - py, q[2] - pz, eps)) return v;
    }
    return -1;
  }
  find(p: P3): number {
    const px = p[0], py = p[1], pz = p[2], c = this.cell, r = 2 * this.eps;
    const gx = Math.floor(px / c), gy = Math.floor(py / c), gz = Math.floor(pz / c);
    const x0 = px - gx * c <= r ? -1 : 0, x1 = (gx + 1) * c - px <= r ? 1 : 0;
    const y0 = py - gy * c <= r ? -1 : 0, y1 = (gy + 1) * c - py <= r ? 1 : 0;
    const z0 = pz - gz * c <= r ? -1 : 0, z1 = (gz + 1) * c - pz <= r ? 1 : 0;
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) for (let m = z0; m <= z1; m++) {
      const v = this.cellMatch(this.grid.get(hashCell3(gx + i, gy + j, gz + m)), px, py, pz);
      if (v >= 0) return v;
    }
    return -1;
  }
  add(p: P3): number {
    const f = this.find(p);
    if (f >= 0) return f;
    const c = this.cell, v = this.points.length;
    const k = hashCell3(Math.floor(p[0] / c), Math.floor(p[1] / c), Math.floor(p[2] / c));
    this.points.push(p); appendToMapArray(this.grid, k, v); return v;
  }
  /**
   * Look up `p` against already-indexed active points in `this.grid`, or append `p` to `this.points`
   * without indexing it in `this.grid`. Sound ONLY when all active points have already been added via
   * `add()` and all subsequent `findOrAppendCertified` points belong to one certified vertex set whose
   * pairwise separation strictly exceeds `this.eps` (#5148).
   */
  findOrAppendCertified(p: P3): number {
    if (this.grid.size > 0) {
      const hit = this.find(p);
      if (hit >= 0) return hit;
    }
    const v = this.points.length;
    this.points.push(p);
    return v;
  }
}
export const pointOf = (k: Curve3, u: number): P3 => k.kind === 'line' ? addScaled(k.p, sub(k.q, k.p), u) : k.kind === 'param' ? paramAt(k, u) : arcAt(k, k.sweep * u);
export const startOf = (k: Curve3): P3 => k.kind === 'line' ? k.p : k.kind === 'param' ? k.at(k.t0) : arcAt(k, 0);
export const endOf = (k: Curve3): P3 => k.kind === 'line' ? k.q : k.kind === 'param' ? k.at(k.t1) : arcAt(k, k.sweep);
export const midOf = (k: Curve3): P3 => k.kind === 'line' ? midpoint3(k.p, k.q) : k.kind === 'param' ? paramAt(k, 0.5) : arcAt(k, k.sweep / 2);
/** The box lo–hi grown to take p padded by pad. */
function widen(lo: P3, hi: P3, p: P3, pad: number): void { for (let i = 0; i < 3; i++) { if (p[i] - pad < lo[i]) lo[i] = p[i] - pad; if (p[i] + pad > hi[i]) hi[i] = p[i] + pad; } }
/** Writes `k`'s `eps`-padded 3D AABB `[loX, loY, loZ, hiX, hiY, hiZ]` into `out[offset .. offset + 5]`. */
export function curve3BoxInto(k: Curve3, eps: number, out: Float64Array, offset: number): void {
  if (k.kind === 'line') {
    const p = k.p, q = k.q;
    out[offset] = (p[0] < q[0] ? p[0] : q[0]) - eps;
    out[offset + 1] = (p[1] < q[1] ? p[1] : q[1]) - eps;
    out[offset + 2] = (p[2] < q[2] ? p[2] : q[2]) - eps;
    out[offset + 3] = (p[0] > q[0] ? p[0] : q[0]) + eps;
    out[offset + 4] = (p[1] > q[1] ? p[1] : q[1]) + eps;
    out[offset + 5] = (p[2] > q[2] ? p[2] : q[2]) + eps;
    return;
  }
  if (k.kind === 'arc') {
    const c = k.c, pad = k.r + eps;
    out[offset] = c[0] - pad;
    out[offset + 1] = c[1] - pad;
    out[offset + 2] = c[2] - pad;
    out[offset + 3] = c[0] + pad;
    out[offset + 4] = c[1] + pad;
    out[offset + 5] = c[2] + pad;
    return;
  }
  const pre = sampledOf(k), lo = pre.min, hi = pre.max;
  out[offset] = lo[0] - eps;
  out[offset + 1] = lo[1] - eps;
  out[offset + 2] = lo[2] - eps;
  out[offset + 3] = hi[0] + eps;
  out[offset + 4] = hi[1] + eps;
  out[offset + 5] = hi[2] + eps;
}
/** The vertices whose positions fall in the curve's box widened by eps (every vertex onCurve could take). */
export function nearCurve(bvh: Bvh3, k: Curve3, eps: number, out: number[]): number[] {
  const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
  if (k.kind === 'line') { widen(lo, hi, k.p, eps); widen(lo, hi, k.q, eps); }
  else if (k.kind === 'arc') widen(lo, hi, k.c, k.r + eps);
  else { const pre = sampledOf(k); widen(lo, hi, pre.min, eps); widen(lo, hi, pre.max, eps); }
  out.length = 0;
  return bvh.queryBox(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], 0, out);
}
/** Parameter in [0, 1] of a point on the curve, or null when it is not on it (within eps). */
const sampled = new WeakMap<Curve3, { ps: P3[]; min: P3; max: P3 }>();
function sampledOf(k: Extract<Curve3, { kind: 'param' }>): { ps: P3[]; min: P3; max: P3 } {
  let pre = sampled.get(k);
  if (!pre) { const ps = Array.from({ length: 65 }, (_, i) => paramAt(k, i / 64)), pad = dist(ps[1], ps[0]) + dist(ps[64], ps[63]);
    pre = { ps, min: [minAt(ps, 0) - pad, minAt(ps, 1) - pad, minAt(ps, 2) - pad], max: [maxAt(ps, 0) + pad, maxAt(ps, 1) + pad, maxAt(ps, 2) + pad] }; sampled.set(k, pre); }
  return pre;
}
export function onCurve(k: Curve3, x: P3, eps: number): number | null {
  if (k.kind === 'param') {
    // Samples and their box, once per curve: most vertices are far from most curves.
    const pre = sampledOf(k);
    if (![0, 1, 2].every(a => x[a] >= pre!.min[a] - eps && x[a] <= pre!.max[a] + eps)) return null;
    const d2 = (u: number) => { const p = paramAt(k, u); return (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2; };
    let best = 0, bd = Infinity; for (let i = 0; i <= 64; i++) { const p = pre.ps[i], v = (p[0] - x[0]) ** 2 + (p[1] - x[1]) ** 2 + (p[2] - x[2]) ** 2; if (v < bd) { bd = v; best = i; } }
    let lo = Math.max(0, (best - 1) / 64), hi = Math.min(1, (best + 1) / 64);
    for (let i = 0; i < 60; i++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (d2(m1) < d2(m2)) hi = m2; else lo = m1; }
    const u = (lo + hi) / 2;
    return Math.sqrt(d2(u)) <= eps && dist(paramAt(k, u), startOf(k)) > eps && dist(paramAt(k, u), endOf(k)) > eps ? u : null;
  }
  if (k.kind === 'line') { const d = sub(k.q, k.p), t = dotSub(x, k.p, d) / lenSq(d); return t > 0 && t < 1 && dist(addScaled(k.p, d, t), x) <= eps ? t : null; }
  const d = sub(x, k.c), h = dot(d, k.n), inPlane = subScaled(d, k.n, h);
  if (Math.abs(h) > eps || Math.abs(len(inPlane) - k.r) > eps) return null;
  let phi = Math.atan2(dot(inPlane, cross(k.n, k.u)), dot(inPlane, k.u)); if (phi < 0) phi += TWO_PI;
  const t = phi / k.sweep; return t > 0 && t < 1 && phi * k.r > eps && (k.sweep - phi) * k.r > eps ? t : null;
}
export function part(k: Curve3, t0: number, t1: number, p: P3, q: P3): Curve3 {
  if (k.kind === 'line') return { kind: 'line', p, q };
  if (k.kind === 'param') return { ...k, t0: k.t0 + (k.t1 - k.t0) * t0, t1: k.t0 + (k.t1 - k.t0) * t1 };
  const e2 = cross(k.n, k.u), phi = k.sweep * t0;
  return { ...k, u: unit(addScaled(scale(k.u, Math.cos(phi)), e2, Math.sin(phi))), sweep: k.sweep * (t1 - t0) };
}
/** A kept piece that is an input face as it was (`frozen`): its loops and edges are taken from its B-rep, not rebuilt. */
export interface FrozenFace { readonly face: BrepFaceRecord; readonly brep: Brep }
type BrepFaceRecord = Brep['faces'][number];

/** Build analytic/NURBS face descriptors and 2D trimmed parameter regions for every face of a B-rep. */
export function buildAnalyticFaces(brep: Brep, tol: number): GFace[] {
  return facesOf(brep, 0, tol);
}
