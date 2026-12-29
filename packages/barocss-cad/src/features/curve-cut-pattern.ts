// CUT placement on authored paths. The legacy straight leaf retains its original Number arithmetic.
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { gauss } from '../core/quadrature.js';
import { binary64Dyadic } from '../core/dyadic.js';
import type { Curve, Point } from '../types.js';
import { QuadraticCutWork } from './quadratic-cut-arithmetic.js';
import { planQuarterCircleCut } from './quarter-circle-cut-plan.js';
import { cutNormBounds, cutLengthNumbers, planQuadraticCut, type CurveCutPathPlan } from './quadratic-cut-plan.js';
import { dist, clamp, div3, dot, cross2, len, sub } from '../core/vec3.js';

/** The same raw NURBS fields accepted by the part model's sweep-curve feature. */
export type RawNurbsPath = {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly (readonly [number, number, number])[];
  readonly weights: readonly number[];
};

type Refuse = (code: 'INPUT' | 'CAPABILITY' | 'PARAMETER', message: string) => never;
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function midpoint(a: number, middle: number, b: number): boolean {
  const av = binary64Dyadic(a), mv = binary64Dyadic(middle), bv = binary64Dyadic(b);
  const exponent = Math.max(av.k, mv.k, bv.k);
  const left = av.m << BigInt(exponent - av.k), mid = mv.m << BigInt(exponent - mv.k), right = bv.m << BigInt(exponent - bv.k);
  return left + right === 2n * mid;
}

/** Internal plan only: no body copies, curve refinement, input mutation or Boolean calls. */
function legacyCurveCutOffsets(path: unknown, spacing: number, count: number, lengthLimit: number, fail: Refuse): Point[] {
  if (!record(path)) return fail('INPUT', 'path must be a NURBS curve { degree, knots, controlPoints, weights }');
  if ('objectId' in path || 'sketch' in path) return fail('CAPABILITY', 'a kernel path cut pattern takes raw NURBS data; direct or sketch references require cad-model');
  if (Object.keys(path).some(key => !['degree', 'knots', 'controlPoints', 'weights'].includes(key))) return fail('INPUT', 'path contains an unknown field');
  const curve = { kind: 'curve', id: 'path', ...path } as unknown as Curve;
  try { validateCurve(curve); }
  catch (cause) { return fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
  if (curve.degree !== 1 && curve.degree !== 2) return fail('CAPABILITY', 'path cut patterns support only open polylines and exact quadratic straight spans');
  for (const point of curve.controlPoints) for (const value of point) if (Math.abs(value) > lengthLimit) return fail('PARAMETER', 'path coordinates must be within ±10000 mm');
  for (const weight of curve.weights) if (weight !== 1) return fail('CAPABILITY', 'path cut pattern weights must all be 1');
  const points: Point[] = [];
  if (curve.degree === 1) points.push(...curve.controlPoints);
  else {
    const { controlPoints: poles, knots } = curve;
    if (poles.length % 2 !== 1) return fail('CAPABILITY', 'quadratic path must consist of complete C0 straight spans');
    for (let i = 3; i < poles.length; i += 2) if (knots[i] !== knots[i + 1]) return fail('CAPABILITY', 'quadratic path needs double interior knots between straight spans');
    for (let i = 0; i + 2 < poles.length; i += 2) {
      for (let axis = 0; axis < 3; axis++) if (!midpoint(poles[i][axis], poles[i + 1][axis], poles[i + 2][axis])) return fail('CAPABILITY', 'quadratic path middle poles must be exact straight-span midpoints');
      points.push(poles[i]);
    }
    points.push(poles[poles.length - 1]);
  }
  const first = points[0], last = points[points.length - 1];
  if (first[0] === last[0] && first[1] === last[1] && first[2] === last[2]) return fail('CAPABILITY', 'path cut patterns require an open path');
  const lengths: number[] = [], ends: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = dist(b, a);
    if (!(length > 0)) return fail('INPUT', 'path cut pattern segments must have positive length');
    if (!(total + length > total)) return fail('INPUT', 'path segment length is below the accumulated length resolution');
    lengths.push(length); total += length; ends.push(total);
  }
  if ((count - 1) * spacing > total) return fail('PARAMETER', 'last cut placement exceeds the open path length');
  const offsets: Point[] = [[0, 0, 0]];
  let segment = 0;
  for (let k = 1; k < count; k++) {
    const distance = k * spacing;
    while (distance > ends[segment]) segment++;
    const start = points[segment], end = points[segment + 1];
    const fraction = distance === ends[segment] ? 1 : clamp((distance - (segment ? ends[segment - 1] : 0)) / lengths[segment], 0, 1);
    const offset: Point = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      const value = (fraction === 1 ? end[axis] : start[axis] + fraction * (end[axis] - start[axis])) - first[axis];
      if (!Number.isFinite(value) || Math.abs(value) > lengthLimit) return fail('PARAMETER', 'path cut pattern offsets must be within ±10000 mm');
      offset[axis] = value;
    }
    offsets.push(offset);
  }
  return offsets;
}


function data(object: object, key: string, fail: Refuse): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !('value' in descriptor)) return fail('INPUT', 'path must contain only owned data properties');
  return descriptor.value;
}
function list(value: unknown, maximum: number, fail: Refuse): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) return fail('INPUT', 'path array is missing or exceeds the native path limit');
  for (const name of Reflect.ownKeys(value)) if (typeof name !== 'string' || name !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(name) || Number(name) >= value.length)) return fail('INPUT', 'path array contains an unknown property');
  const result: unknown[] = [];
  for (let i = 0; i < value.length; i++) result.push(data(value, String(i), fail));
  return result;
}
function numeric(value: unknown, fail: Refuse): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail('INPUT', 'path requires finite numeric data');
  return value;
}
/** Own the query input before validation, including every nested numeric array. */
function snapshot(raw: unknown, fail: Refuse): RawNurbsPath {
  if (!record(raw) || Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null) return fail('INPUT', 'path must be a plain NURBS data object');
  for (const key of Reflect.ownKeys(raw)) if (typeof key !== 'string' || !['degree', 'knots', 'controlPoints', 'weights'].includes(key)) return fail('INPUT', 'path contains an unknown field');
  const degree = numeric(data(raw, 'degree', fail), fail), knots: number[] = [], weights: number[] = [], controlPoints: [number, number, number][] = [];
  for (const v of list(data(raw, 'knots', fail), 70, fail)) knots.push(numeric(v, fail));
  for (const v of list(data(raw, 'weights', fail), 64, fail)) weights.push(numeric(v, fail));
  for (const p of list(data(raw, 'controlPoints', fail), 64, fail)) {
    const row = list(p, 3, fail); if (row.length !== 3) return fail('INPUT', 'path poles need three coordinates');
    controlPoints.push([numeric(row[0], fail), numeric(row[1], fail), numeric(row[2], fail)]);
  }
  const path = { degree, knots, controlPoints, weights };
  try { validateCurve({ kind: 'curve', id: 'path', ...path }); } catch (cause) { return fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
  return path;
}
function checkedMidpoint(a: number, middle: number, b: number, work: QuadraticCutWork): boolean {
  return work.cmp(work.add(work.from(a), work.from(b)), work.scale(work.from(middle), 1)) === 0;
}
function curved(path: RawNurbsPath, work: QuadraticCutWork): boolean {
  if (path.degree !== 2 || path.controlPoints.length !== 3) return false;
  for (let axis = 0; axis < 3; axis++) if (!checkedMidpoint(path.controlPoints[0][axis], path.controlPoints[1][axis], path.controlPoints[2][axis], work)) return true;
  return false;
}
function isCanonicalQuarterArc(path: RawNurbsPath): boolean {
  const { controlPoints: poles, knots, weights } = path;
  if (poles.length !== 3 || weights[0] !== 1 || weights[1] !== Math.SQRT1_2 || weights[2] !== 1) return false;
  if (knots.length !== 6 || knots.some((k, i) => k !== (i < 3 ? 0 : 1))) return false;
  const [s, c, e] = poles;
  if (c[2] !== s[2] || e[2] !== s[2]) return false;
  return (c[0] === s[0] && e[1] === c[1]) || (c[1] === s[1] && e[0] === c[0]);
}
function hasCircularArcWeight(path: RawNurbsPath): boolean {
  if (path.degree !== 2 || path.controlPoints.length < 3 || path.controlPoints.length % 2 !== 1) return false;
  for (let i = 1; i < path.weights.length; i += 2) {
    const w = path.weights[i];
    if (w > 0 && w < 1) return true;
  }
  return false;
}
/** Exact analytic arc-length sampling for single- or multi-span rational circular arcs (0 < w1 < 1) and mixed straight spans. */
function planCircularArcPath(path: RawNurbsPath, spacing: number, count: number, limit: number, fail: Refuse): CurveCutPathPlan {
  const { controlPoints: poles, knots: k, weights } = path;
  if (poles.length < 3 || poles.length % 2 !== 1) return fail('CAPABILITY', 'circular arc path must consist of complete quadratic spans');
  for (const point of poles) for (const value of point) if (Math.abs(value) > limit) return fail('PARAMETER', 'path coordinates must be within ±10000 mm');
  if (k[0] !== k[1] || k[1] !== k[2] || k[k.length - 3] !== k[k.length - 2] || k[k.length - 2] !== k[k.length - 1] || !(k[2] < k[k.length - 3])) {
    return fail('CAPABILITY', 'circular arc path must be clamped');
  }
  for (let i = 3; i < poles.length; i += 2) {
    if (k[i] !== k[i + 1] || !(k[i] > k[i - 1])) return fail('CAPABILITY', 'circular arc path needs strictly increasing double interior knots');
  }
  const first = poles[0], last = poles[poles.length - 1];
  if (dist(first, last) <= 1e-9) return fail('CAPABILITY', 'path cut patterns require an open path');
  type Span =
    | { kind: 'line'; p0: readonly [number, number, number]; p2: readonly [number, number, number]; len: number }
    | { kind: 'arc'; p0: readonly [number, number, number]; p2: readonly [number, number, number]; len: number; r: number; uh: Point; rIn: Point };
  const spans: Span[] = [], ends: number[] = [];
  let total = 0;
  for (let i = 0; i + 2 < poles.length; i += 2) {
    const p0 = poles[i], p1 = poles[i + 1], p2 = poles[i + 2];
    const w0 = weights[i], w1 = weights[i + 1], w2 = weights[i + 2];
    if (w0 !== 1 || w2 !== 1) return fail('CAPABILITY', 'circular arc span endpoint weights must be 1');
    let span: Span;
    if (w1 === 1) {
      const len = dist(p2, p0);
      if (!(len > 0)) return fail('INPUT', 'path cut pattern segments must have positive length');
      const tol = 1e-7 * Math.max(1, len);
      for (let a = 0; a < 3; a++) {
        if (Math.abs(p1[a] - 0.5 * (p0[a] + p2[a])) > tol) return fail('CAPABILITY', 'straight spans in a circular arc path must have midpoint control poles');
      }
      span = { kind: 'line', p0, p2, len };
    } else if (w1 > 0 && w1 < 1) {
      const u: Point = sub(p1, p0);
      const v: Point = sub(p2, p1);
      const lu = Math.hypot(u[0], u[1], u[2]), lv = Math.hypot(v[0], v[1], v[2]);
      if (!(lu > 0) || !(lv > 0) || Math.abs(lu - lv) > 1e-6 * Math.max(1, lu, lv)) {
        return fail('CAPABILITY', 'circular arc span control legs must be equal and positive');
      }
      const uh: Point = div3(u, lu);
      const vh: Point = div3(v, lv);
      const nx = uh[1] * vh[2] - uh[2] * vh[1], ny = uh[2] * vh[0] - uh[0] * vh[2], nz = cross2(uh, vh);
      const nLen = Math.hypot(nx, ny, nz);
      if (!(nLen > 1e-9)) return fail('CAPABILITY', 'circular arc span control triangle must be noncollinear');
      const cosTheta = clamp(dot(uh, vh), -1, 1);
      const expectedW = Math.sqrt(Math.max(0, 0.5 * (1 + cosTheta)));
      if (Math.abs(w1 - expectedW) > 1e-6) {
        return fail('CAPABILITY', 'path cut pattern weights must all be 1 or consistent circular arc weights cos(theta/2)');
      }
      const sinHalf = Math.sqrt(Math.max(0, 1 - w1 * w1));
      const r = 0.5 * (lu + lv) * w1 / sinHalf;
      const theta = 2 * Math.acos(clamp(w1, -1, 1));
      const len = r * theta;
      if (!Number.isFinite(len) || !(len > 0)) return fail('INPUT', 'circular arc span must have positive length');
      const nhx = nx / nLen, nhy = ny / nLen, nhz = nz / nLen;
      const rIn: Point = [nhy * uh[2] - nhz * uh[1], nhz * uh[0] - nhx * uh[2], nhx * uh[1] - nhy * uh[0]];
      span = { kind: 'arc', p0, p2, len, r, uh, rIn };
    } else {
      return fail('CAPABILITY', 'path cut pattern weights must all be 1 or valid circular arc weights');
    }
    if (!(total + span.len > total)) return fail('INPUT', 'path segment length is below the accumulated length resolution');
    spans.push(span); total += span.len; ends.push(total);
  }
  if ((count - 1) * spacing > total) return fail('PARAMETER', 'last cut placement exceeds the open path length');
  const offsets: Point[] = [[0, 0, 0]];
  let seg = 0;
  for (let idx = 1; idx < count; idx++) {
    const distance = idx * spacing;
    while (seg + 1 < spans.length && distance > ends[seg]) seg++;
    const span = spans[seg], local = seg ? distance - ends[seg - 1] : distance;
    const offset: Point = [0, 0, 0];
    if (distance === ends[seg]) {
      for (let a = 0; a < 3; a++) offset[a] = span.p2[a] - first[a];
    } else if (span.kind === 'line') {
      const f = clamp(local / span.len, 0, 1);
      for (let a = 0; a < 3; a++) offset[a] = span.p0[a] + f * (span.p2[a] - span.p0[a]) - first[a];
    } else {
      const ang = local / span.r, omc = 2 * Math.sin(0.5 * ang) ** 2, sa = Math.sin(ang);
      for (let a = 0; a < 3; a++) offset[a] = span.p0[a] + span.r * (omc * span.rIn[a] + sa * span.uh[a]) - first[a];
    }
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(offset[a]) || Math.abs(offset[a]) > limit) return fail('PARAMETER', 'path cut pattern offsets must be within ±10000 mm');
    }
    offsets.push(offset);
  }
  const eps = total * 1e-12;
  return { offsets, length: { lower: Math.max(0, total - eps), upper: total + eps, estimate: total } };
}
function quadratic(path: RawNurbsPath, spacing: number, count: number, limit: number, fail: Refuse, work: QuadraticCutWork): CurveCutPathPlan {
  if (isCanonicalQuarterArc(path)) return planQuarterCircleCut(path, spacing, count, limit, work);
  if (hasCircularArcWeight(path)) return planCircularArcPath(path, spacing, count, limit, fail);
  const k = path.knots;
  if (k.length !== 6 || k[0] !== k[1] || k[1] !== k[2] || k[3] !== k[4] || k[4] !== k[5] || !(k[2] < k[3])) return fail('CAPABILITY', 'a curved quadratic needs one clamped span');
  for (const point of path.controlPoints) for (const value of point) if (Math.abs(value) > limit) return fail('PARAMETER', 'path coordinates must be within ±10000 mm');
  for (const weight of path.weights) if (weight !== 1) return fail('CAPABILITY', 'path cut pattern weights must all be 1 or consistent circular arc weights');
  const plan = planQuadraticCut(path.controlPoints, spacing, count, limit, fail, work);
  return { offsets: plan.offsets, length: plan.length };
}
function isHigherDegreeNurbs(path: RawNurbsPath): boolean {
  return path.degree >= 3 && path.degree <= 5;
}

/** Exact adaptive Gauss-Legendre arc-length planner for open clamped degree 3..5 NURBS paths (splines, cubic Beziers, mixed lifted chains). */
function planGeneralNurbsPath(path: RawNurbsPath, spacing: number, count: number, limit: number, fail: Refuse): CurveCutPathPlan {
  const { degree, knots, controlPoints: poles, weights } = path;
  for (const point of poles) for (const value of point) if (Math.abs(value) > limit) return fail('PARAMETER', 'path coordinates must be within ±10000 mm');
  const n = poles.length;
  const uStart = knots[degree], uEnd = knots[n];
  const knotTol = 1e-12 * Math.max(1, Math.abs(uStart), Math.abs(uEnd));
  const curve: Curve = { kind: 'curve', id: 'path', degree, knots: [...knots], controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point), weights: [...weights] };
  const [domLo, domHi] = curveDomain(curve);
  const pStart = evaluateCurve(curve, domLo);
  const pEnd = evaluateCurve(curve, domHi);
  if (dist(pStart, pEnd) <= 1e-9) return fail('CAPABILITY', 'path cut patterns require an open path');

  const d1Eval = curveD1Evaluator(curve);
  const speedAt = (u: number): number => {
    const uc = clamp(u, domLo, domHi);
    try {
      const s = len(d1Eval(uc).derivative);
      if (Number.isFinite(s)) return s;
    } catch { /* C0 knot fallback below */ }
    const eps = Math.max((domHi - domLo) * 1e-7, 1e-10);
    const a = Math.max(domLo, uc - eps), b = Math.min(domHi, uc + eps);
    return b > a ? dist(evaluateCurve(curve, b), evaluateCurve(curve, a)) / (b - a) : 0;
  };
  const G = gauss(8);
  const integrateSpeed = (a: number, b: number): number => {
    const h = b - a;
    if (!(h > 0)) return 0;
    let sum = 0;
    for (let i = 0; i < G.x.length; i++) sum += G.w[i] * speedAt(a + h * G.x[i]);
    return sum * h;
  };

  // Build knot-aligned adaptive sub-intervals so C0/C2 transitions and high-curvature bends integrate to < 1e-11 relative error.
  const breaks: number[] = [domLo];
  for (let i = degree + 1; i < n; i++) {
    const kv = knots[i];
    if (kv > breaks[breaks.length - 1] + knotTol && kv < domHi - knotTol) breaks.push(kv);
  }
  breaks.push(domHi);

  type SubSpan = { a: number; b: number; s0: number; s1: number };
  const rawSpans: { a: number; b: number; len: number }[] = [];
  const pushAdaptive = (a: number, b: number, whole: number, depth: number): void => {
    const m = 0.5 * (a + b);
    const left = integrateSpeed(a, m), right = integrateSpeed(m, b);
    if (depth < 4 && Math.abs((left + right) - whole) > 1e-11 * Math.max(1, whole)) {
      pushAdaptive(a, m, left, depth + 1);
      pushAdaptive(m, b, right, depth + 1);
    } else {
      rawSpans.push({ a, b, len: left + right });
    }
  };
  for (let i = 0; i < breaks.length - 1; i++) {
    const a = breaks[i], b = breaks[i + 1];
    const subCount = 4;
    for (let j = 0; j < subCount; j++) {
      const sa = a + ((b - a) * j) / subCount;
      const sb = a + ((b - a) * (j + 1)) / subCount;
      pushAdaptive(sa, sb, integrateSpeed(sa, sb), 0);
    }
  }
  let total = 0;
  const spans: SubSpan[] = [];
  for (const sp of rawSpans) {
    const s0 = total;
    total += sp.len;
    spans.push({ a: sp.a, b: sp.b, s0, s1: total });
  }
  if (!Number.isFinite(total) || !(total > 1e-9)) return fail('INPUT', 'path cut pattern segments must have positive length');
  if ((count - 1) * spacing > total + 1e-10 * Math.max(1, total)) {
    return fail('PARAMETER', 'last cut placement exceeds the open path length');
  }

  const offsets: Point[] = [[0, 0, 0]];
  let segIdx = 0;
  for (let k = 1; k < count; k++) {
    const target = Math.min(k * spacing, total);
    while (segIdx + 1 < spans.length && target > spans[segIdx].s1) segIdx++;
    const sp = spans[segIdx];
    const localTarget = Math.max(0, target - sp.s0);
    const spanLen = sp.s1 - sp.s0;
    let lo = sp.a, hi = sp.b;
    let u = spanLen > 1e-15 ? lo + (hi - lo) * clamp(localTarget / spanLen, 0, 1) : lo;
    const tol = 1e-11 * Math.max(1, total);
    for (let iter = 0; iter < 32; iter++) {
      const f = integrateSpeed(sp.a, u) - localTarget;
      if (Math.abs(f) <= tol || (hi - lo) <= 1e-14 * Math.max(1, domHi - domLo)) break;
      if (f < 0) lo = u; else hi = u;
      const df = speedAt(u);
      const next = df > 1e-12 ? u - f / df : 0.5 * (lo + hi);
      u = (next > lo && next < hi) ? next : 0.5 * (lo + hi);
    }
    const pt = evaluateCurve(curve, u);
    const offset: Point = [pt[0] - pStart[0], pt[1] - pStart[1], pt[2] - pStart[2]];
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(offset[a]) || Math.abs(offset[a]) > limit) {
        return fail('PARAMETER', 'path cut pattern offsets must be within ±10000 mm');
      }
    }
    offsets.push(offset);
  }
  const eps = total * 1e-10;
  return { offsets, length: { lower: Math.max(0, total - eps), upper: total + eps, estimate: total } };
}

/** One owned earlier-source plan preserves the existing curved and exact straight leaves. */
export function priorCurveCutPlan(path: unknown, spacing: number, count: number, lengthLimit: number, fail: Refuse): { offsets: Point[]; kind: 'straight' | 'quadratic' | 'quarter-arc' | 'circular-arc' | 'nurbs' } {
  const owned = snapshot(path, fail), level = owned.controlPoints[0][2];
  if (owned.controlPoints.some(point => point[2] !== level))
    return fail('CAPABILITY', 'earlier-source path cut patterns require one exact constant authored Z');
  if (isHigherDegreeNurbs(owned)) {
    const { offsets } = planGeneralNurbsPath(owned, spacing, count, lengthLimit, fail);
    return { offsets, kind: 'nurbs' };
  }
  if (hasCircularArcWeight(owned)) {
    const work = new QuadraticCutWork(fail); work.take(16384);
    const canon = isCanonicalQuarterArc(owned);
    const { offsets } = canon ? planQuarterCircleCut(owned, spacing, count, lengthLimit, work) : planCircularArcPath(owned, spacing, count, lengthLimit, fail);
    return { offsets, kind: canon ? 'quarter-arc' : 'circular-arc' };
  }
  if (owned.degree === 2 && owned.controlPoints.length === 3) {
    const work = new QuadraticCutWork(fail); work.take(16384);
    if (curved(owned, work)) {
      const { offsets } = quadratic(owned, spacing, count, lengthLimit, fail, work);
      return { offsets, kind: 'quadratic' };
    }
  }
  return { offsets: legacyCurveCutOffsets(owned, spacing, count, lengthLimit, fail), kind: 'straight' };
}

/** Preserve the legacy offset leaf; curved three-pole spans, rational circular arcs, and degree 3..5 NURBS use analytic/certified planning. */
export function curveCutOffsets(path: unknown, spacing: number, count: number, lengthLimit: number, fail: Refuse, scope?: 'prior-xy-linear'): Point[] {
  if (scope === 'prior-xy-linear') return priorCurveCutPlan(path, spacing, count, lengthLimit, fail).offsets;
  const degree = record(path) ? Object.getOwnPropertyDescriptor(path, 'degree') : undefined;
  const poles = record(path) ? Object.getOwnPropertyDescriptor(path, 'controlPoints') : undefined;
  if (degree && !('value' in degree) || poles && !('value' in poles)) return fail('INPUT', 'path must contain only owned data properties');
  if (degree && 'value' in degree && typeof degree.value === 'number' && degree.value >= 3 && degree.value <= 5) {
    const owned = snapshot(path, fail);
    return planGeneralNurbsPath(owned, spacing, count, lengthLimit, fail).offsets;
  }
  if (degree && 'value' in degree && degree.value === 2 && poles && 'value' in poles && Array.isArray(poles.value) && poles.value.length >= 3) {
    const work = new QuadraticCutWork(fail); work.take(16384);
    const owned = snapshot(path, fail);
    if (hasCircularArcWeight(owned) || curved(owned, work)) return quadratic(owned, spacing, count, lengthLimit, fail, work).offsets;
  }
  return legacyCurveCutOffsets(path, spacing, count, lengthLimit, fail);
}

/** Query-only exact qualification avoids the legacy decoder's uncharged trailing-zero loop.
 * The Number leaf receives the very same authored span endpoints in the very same order.
 */
function legacyQueryPath(path: RawNurbsPath, limit: number, fail: Refuse, work: QuadraticCutWork): RawNurbsPath {
  if (path.degree !== 2) return path;
  const { controlPoints: poles, knots } = path;
  for (const point of poles) for (const value of point) if (Math.abs(value) > limit) return fail('PARAMETER', 'path coordinates must be within ±10000 mm');
  for (const weight of path.weights) if (weight !== 1) return fail('CAPABILITY', 'path cut pattern weights must all be 1');
  if (poles.length % 2 !== 1) return fail('CAPABILITY', 'quadratic path must consist of complete C0 straight spans');
  for (let i = 3; i < poles.length; i += 2) if (knots[i] !== knots[i + 1]) return fail('CAPABILITY', 'quadratic path needs double interior knots between straight spans');
  const points: (readonly [number, number, number])[] = [], lineKnots = [0, 0], weights: number[] = [];
  for (let i = 0; i + 2 < poles.length; i += 2) {
    for (let axis = 0; axis < 3; axis++) if (!checkedMidpoint(poles[i][axis], poles[i + 1][axis], poles[i + 2][axis], work)) return fail('CAPABILITY', 'quadratic path middle poles must be exact straight-span midpoints');
    points.push(poles[i]); weights.push(1);
  }
  points.push(poles[poles.length - 1]); weights.push(1);
  for (let i = 1; i < points.length; i++) lineKnots.push(i);
  lineKnots.push(points.length - 1);
  return { degree: 1, knots: lineKnots, controlPoints: points, weights };
}
/** Shared geometry query. Legacy offsets/admission retain their old Number contract; bounds are diagnostic. */
export function planCurveCutPath(raw: unknown, spacing: number, count: number, limit: number, fail: Refuse): CurveCutPathPlan {
  const w = new QuadraticCutWork(fail);
  // Pre-reserve bounded descriptor/native admission and Number-only legacy work before executing it.
  // Exact midpoint qualification is separately charged through this same work owner, not this reserve.
  w.take(16384);
  if (!Number.isFinite(spacing) || !(spacing > 0) || spacing > limit) return fail('PARAMETER', 'path cut pattern needs a positive spacing within 10000');
  if (!Number.isInteger(count) || count < 1 || count > 64) return fail('PARAMETER', 'path cut pattern count must be an integer from 1 to 64');
  const owned = snapshot(raw, fail);
  if (isHigherDegreeNurbs(owned)) return planGeneralNurbsPath(owned, spacing, count, limit, fail);
  if (hasCircularArcWeight(owned) || curved(owned, w)) return quadratic(owned, spacing, count, limit, fail, w);
  const linear = legacyQueryPath(owned, limit, fail, w);
  const offsets = legacyCurveCutOffsets(linear, spacing, count, limit, fail);
  let lower = w.from(0), upper = lower, estimate = 0;
  for (let i = 1; i < linear.controlPoints.length; i++) {
    const coordinates = [], a = linear.controlPoints[i - 1], b = linear.controlPoints[i];
    for (let axis = 0; axis < 3; axis++) coordinates.push(w.sub(w.from(b[axis]), w.from(a[axis])));
    const bounds = cutNormBounds(w, coordinates, -40); lower = w.add(lower, bounds[0]); upper = w.add(upper, bounds[1]);
    estimate += dist(b, a);
  }
  return { offsets, length: cutLengthNumbers(w, lower, upper, estimate) };
}
