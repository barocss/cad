// Exact geometric enclosing bounding boxes for NURBS curves, surfaces, and B-reps.
// Unlike chordal tessellation vertices (which undercut convex curved arcs/surfaces) and coarse control-hull
// boxes (which over-inflate curved or padded carriers), these routines combine exact Boehm Bézier
// decomposition, analytic derivative roots, analytic surface critical points, and 2D branch-and-bound.
import {
  curveDomain,
  curveEvaluator,
  surfaceD1Into,
  surfaceDomain,
  surfaceEvaluatorInto,
  validateCurve,
  validateSurface,
} from '../core/math.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { readFaceGeometry } from './analytic-surface.js';
import type { AnalyticSurfaceDescriptor, Brep, BrepFace } from './brep-core.js';
import { wholePatchTest } from './brep-mass-quadrature.js';
import { planar, tessellateBrepWithParameters, type BrepMesh, type FaceParameters } from './brep-tessellate.js';
import type { Curve, Point, Surface, XY } from '../types.js';

type H4 = [number, number, number, number];
export interface EnclosingBounds3 { min: Point; max: Point }

const SURFACE_BNB_REL_TOL = 1e-12;
const SURFACE_BNB_MAX_NODES = 2048;
const SURFACE_BNB_MAX_DEPTH = 24;
const SURFACE_POLISH_STEPS = 5;

const _surfEvalTmp = new Float64Array(3);
const _surfD1Tmp = new Float64Array(9);

// Pascal triangle up to n = 10 (covers all NURBS curve degrees up to 5 -> rational numerator degree 2d-2 <= 8).
const BINOMIAL_TABLE: readonly (readonly number[])[] = [
  [1],
  [1, 1],
  [1, 2, 1],
  [1, 3, 3, 1],
  [1, 4, 6, 4, 1],
  [1, 5, 10, 10, 5, 1],
  [1, 6, 15, 20, 15, 6, 1],
  [1, 7, 21, 35, 35, 21, 7, 1],
  [1, 8, 28, 56, 70, 56, 28, 8, 1],
  [1, 9, 36, 84, 126, 126, 84, 36, 9, 1],
  [1, 10, 45, 120, 210, 252, 210, 120, 45, 10, 1],
];

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (n < BINOMIAL_TABLE.length) return BINOMIAL_TABLE[n][k];
  const m = k > n - k ? n - k : k;
  let r = 1;
  for (let i = 1; i <= m; i++) r = (r * (n - m + i)) / i;
  return r;
}

function growPoint(lo: Point, hi: Point, p: ArrayLike<number>): void {
  const x = p[0], y = p[1], z = p[2];
  if (x < lo[0]) lo[0] = x;
  if (x > hi[0]) hi[0] = x;
  if (y < lo[1]) lo[1] = y;
  if (y > hi[1]) hi[1] = y;
  if (z < lo[2]) lo[2] = z;
  if (z > hi[2]) hi[2] = z;
}

function pointsWithinBox(ps: readonly Point[], lo: Point, hi: Point): boolean {
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p[0] < lo[0] || p[0] > hi[0] || p[1] < lo[1] || p[1] > hi[1] || p[2] < lo[2] || p[2] > hi[2]) return false;
  }
  return true;
}

function gridWithinBox(grid: readonly (readonly Point[])[], lo: Point, hi: Point): boolean {
  for (let i = 0; i < grid.length; i++) {
    if (!pointsWithinBox(grid[i], lo, hi)) return false;
  }
  return true;
}

function collectDistinctKnotsInDomain(knots: readonly number[], t0: number, t1: number): number[] {
  const out: number[] = [t0];
  let prev = t0;
  for (let i = 0; i < knots.length; i++) {
    const k = knots[i];
    if (k > prev && k < t1) {
      out.push(k);
      prev = k;
    }
  }
  if (t1 > prev) out.push(t1);
  return out;
}

function countEqual(xs: readonly number[], v: number): number {
  let c = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] === v) c++;
  return c;
}

function insertKnotCurveOnce(p: number, knots: number[], poles: H4[], u: number, fromLeft: boolean): { knots: number[]; poles: H4[] } {
  let k: number;
  if (fromLeft) {
    k = p;
    while (k + 1 < poles.length && knots[k + 1] <= u) k++;
  } else {
    k = poles.length - 1;
    while (k > p && knots[k] >= u) k--;
  }
  const nextPoles: H4[] = new Array(poles.length + 1);
  for (let i = 0; i <= poles.length; i++) {
    if (i <= k - p) {
      nextPoles[i] = poles[i];
    } else if (i > k) {
      nextPoles[i] = poles[i - 1];
    } else {
      const den = knots[i + p] - knots[i];
      const a = den > 0 ? (u - knots[i]) / den : 0;
      const b = 1 - a;
      const p0 = poles[i - 1], p1 = poles[i];
      nextPoles[i] = [b * p0[0] + a * p1[0], b * p0[1] + a * p1[1], b * p0[2] + a * p1[2], b * p0[3] + a * p1[3]];
    }
  }
  const nextKnots: number[] = new Array(knots.length + 1);
  for (let i = 0; i <= k; i++) nextKnots[i] = knots[i];
  nextKnots[k + 1] = u;
  for (let i = k + 1; i < knots.length; i++) nextKnots[i + 1] = knots[i];
  return { knots: nextKnots, poles: nextPoles };
}

interface CurveBezierSpan {
  readonly a: number;
  readonly b: number;
  readonly poles: readonly H4[];
}

function extractCurveBezierSpans(curve: Curve, t0: number, t1: number): CurveBezierSpan[] {
  const p = curve.degree;
  const origin = curve.controlPoints[0];
  let wMax = 0;
  for (let i = 0; i < curve.weights.length; i++) {
    if (curve.weights[i] > wMax) wMax = curve.weights[i];
  }
  const wScale = wMax > 0 ? 1 / wMax : 1;
  let poles: H4[] = new Array(curve.controlPoints.length);
  for (let i = 0; i < curve.controlPoints.length; i++) {
    const q = curve.controlPoints[i];
    const w = curve.weights[i] * wScale;
    poles[i] = [w * (q[0] - origin[0]), w * (q[1] - origin[1]), w * (q[2] - origin[2]), w];
  }
  let knots = curve.knots.slice();
  const targets = collectDistinctKnotsInDomain(knots, t0, t1);
  for (let ti = 0; ti < targets.length; ti++) {
    const u = targets[ti];
    const have = countEqual(knots, u);
    const need = p - have;
    for (let m = 0; m < need; m++) {
      const next = insertKnotCurveOnce(p, knots, poles, u, u < t1);
      knots = next.knots;
      poles = next.poles;
    }
  }
  const spans: CurveBezierSpan[] = [];
  for (let k = p; k < poles.length; k++) {
    const a = knots[k], b = knots[k + 1];
    if (a >= t0 && b <= t1 && b > a) {
      spans.push({ a, b, poles: poles.slice(k - p, k + 1) });
    }
  }
  return spans;
}

/** Solve c0*(1-u)^2 + 2*c1*(1-u)*u + c2*u^2 = 0 for u in (0, 1). */
function solveBernsteinQuadratic(c0: number, c1: number, c2: number, scale: number): number[] {
  const A = c0 - 2 * c1 + c2;
  const B = 2 * (c1 - c0);
  const C = c0;
  const mag = Math.max(scale, Math.abs(A), Math.abs(B), Math.abs(C), 1e-18);
  const roots: number[] = [];
  if (Math.abs(A) <= 1e-13 * mag) {
    if (Math.abs(B) > 1e-15 * mag) {
      const u = -C / B;
      if (u > 0 && u < 1) roots.push(u);
    }
    return roots;
  }
  let disc = B * B - 4 * A * C;
  const tolDisc = 1e-12 * mag * mag;
  if (disc < -tolDisc) return roots;
  if (disc <= 0) {
    const u = -B / (2 * A);
    if (u > 0 && u < 1) roots.push(u);
    return roots;
  }
  disc = Math.sqrt(disc);
  const q = -0.5 * (B + (B >= 0 ? disc : -disc));
  if (Math.abs(q) > 0) {
    const u1 = q / A;
    if (u1 > 0 && u1 < 1) roots.push(u1);
    const u2 = C / q;
    if (u2 > 0 && u2 < 1 && Math.abs(u2 - u1) > 1e-14) roots.push(u2);
  }
  return roots;
}

function evalBernsteinValAndDeriv(b: Float64Array, m: number, s: number, tmp: Float64Array): [number, number] {
  for (let i = 0; i <= m; i++) tmp[i] = b[i];
  const t = 1 - s;
  for (let r = 1; r < m; r++) {
    for (let i = 0; i <= m - r; i++) tmp[i] = t * tmp[i] + s * tmp[i + 1];
  }
  const d = m * (tmp[1] - tmp[0]);
  const v = t * tmp[0] + s * tmp[1];
  return [v, d];
}

function bisectAndPolishBernstein(b: Float64Array, m: number, l: number, r: number, scale: number, tmp: Float64Array): number {
  let sLo = 0, sHi = 1;
  let fLo = b[0];
  let s = (0 - fLo) / (b[m] - fLo);
  if (!(s > 0 && s < 1)) s = 0.5;
  const epsF = 1e-15 * scale;
  for (let it = 0; it < 44; it++) {
    if (sHi - sLo <= 1e-15) break;
    const [f, df] = evalBernsteinValAndDeriv(b, m, s, tmp);
    if (Math.abs(f) <= epsF) break;
    if ((f > 0) === (fLo > 0)) {
      sLo = s;
      fLo = f;
    } else {
      sHi = s;
    }
    let next = Math.abs(df) > 1e-18 * scale ? s - f / df : 0.5 * (sLo + sHi);
    if (!(next > sLo + 1e-15 * (sHi - sLo) && next < sHi - 1e-15 * (sHi - sLo))) {
      next = 0.5 * (sLo + sHi);
    }
    s = next;
  }
  return l + (r - l) * s;
}

interface BernsteinStackNode {
  readonly b: Float64Array;
  readonly l: number;
  readonly r: number;
  readonly depth: number;
}

function splitBernsteinMidpoint(b: Float64Array, m: number, scratch: Float64Array): { left: Float64Array; right: Float64Array } {
  const left = new Float64Array(m + 1);
  const right = new Float64Array(m + 1);
  for (let i = 0; i <= m; i++) scratch[i] = b[i];
  left[0] = scratch[0];
  right[m] = scratch[m];
  for (let r = 1; r <= m; r++) {
    for (let i = 0; i <= m - r; i++) {
      scratch[i] = 0.5 * (scratch[i] + scratch[i + 1]);
    }
    left[r] = scratch[0];
    right[m - r] = scratch[m - r];
  }
  return { left, right };
}

function countSignChanges(b: Float64Array, m: number): number {
  let prev = 0, changes = 0;
  for (let i = 0; i <= m; i++) {
    const v = b[i];
    if (v === 0) continue;
    const s = v > 0 ? 1 : -1;
    if (prev !== 0 && s !== prev) changes++;
    prev = s;
  }
  return changes;
}

function bernsteinRootsInUnitInterval(coeffs: Float64Array, m: number, scale: number): number[] {
  const roots: number[] = [];
  if (m === 1) {
    const den = coeffs[0] - coeffs[1];
    if (den !== 0) {
      const u = coeffs[0] / den;
      if (u > 0 && u < 1) roots.push(u);
    }
    return roots;
  }
  if (m === 2) {
    return solveBernsteinQuadratic(coeffs[0], coeffs[1], coeffs[2], scale);
  }
  const tmp = new Float64Array(m + 1);
  const stack: BernsteinStackNode[] = [{ b: coeffs, l: 0, r: 1, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const node = stack.pop()!;
    visited++;
    const b = node.b;
    const changes = countSignChanges(b, m);
    if (changes === 0) continue;
    let absMax = 0;
    for (let i = 0; i <= m; i++) {
      const a = Math.abs(b[i]);
      if (a > absMax) absMax = a;
    }
    if (absMax <= 1e-14 * scale || node.depth >= 46 || node.r - node.l <= 1e-13 || visited >= 4096) {
      const mid = 0.5 * (node.l + node.r);
      if (mid > 0 && mid < 1) roots.push(mid);
      continue;
    }
    if (changes === 1 && b[0] * b[m] < 0) {
      const u = bisectAndPolishBernstein(b, m, node.l, node.r, scale, tmp);
      if (u > 0 && u < 1) roots.push(u);
      continue;
    }
    const { left, right } = splitBernsteinMidpoint(b, m, tmp);
    const mid = 0.5 * (node.l + node.r);
    stack.push({ b: right, l: mid, r: node.r, depth: node.depth + 1 });
    stack.push({ b: left, l: node.l, r: mid, depth: node.depth + 1 });
  }
  return roots;
}

function solveSpanAxisExtrema(
  span: CurveBezierSpan,
  axis: 0 | 1 | 2,
  p: number,
  at: (t: number) => Point,
  lo: Point,
  hi: Point,
): void {
  const poles = span.poles;
  const xBase = poles[0][axis] / poles[0][3];
  const dx = new Float64Array(p + 1);
  const wn = new Float64Array(p + 1);
  let wMin = Infinity, wMax = 0, maxAbsX = 0;
  for (let i = 0; i <= p; i++) {
    const w = poles[i][3];
    const xi = poles[i][axis] / w - xBase;
    dx[i] = xi;
    wn[i] = w;
    if (w < wMin) wMin = w;
    if (w > wMax) wMax = w;
    const ax = Math.abs(xi);
    if (ax > maxAbsX) maxAbsX = ax;
  }
  if (maxAbsX === 0) return;

  let roots: number[];
  if (wMax - wMin <= 1e-13 * wMax) {
    const m = p - 1;
    const diff = new Float64Array(m + 1);
    let maxD = 0;
    for (let i = 0; i <= m; i++) {
      const d = dx[i + 1] - dx[i];
      diff[i] = d;
      if (Math.abs(d) > maxD) maxD = Math.abs(d);
    }
    roots = maxD > 0 ? bernsteinRootsInUnitInterval(diff, m, Math.max(maxD, maxAbsX)) : [];
  } else {
    const invWMax = 1 / wMax;
    for (let i = 0; i <= p; i++) wn[i] *= invWMax;
    const m = 2 * p - 2;
    const num = new Float64Array(m + 1);
    for (let i = 0; i < p; i++) {
      const ci = binom(p, i);
      for (let j = i + 1; j <= p; j++) {
        const k = i + j - 1;
        num[k] += (j - i) * wn[i] * wn[j] * (dx[j] - dx[i]) * ((ci * binom(p, j)) / binom(m, k));
      }
    }
    let maxC = 0;
    for (let i = 0; i <= m; i++) if (Math.abs(num[i]) > maxC) maxC = Math.abs(num[i]);
    roots = maxC > 0 ? bernsteinRootsInUnitInterval(num, m, Math.max(maxC, maxAbsX)) : [];
  }

  const dt = span.b - span.a;
  for (let i = 0; i < roots.length; i++) {
    growPoint(lo, hi, at(span.a + dt * roots[i]));
  }
}

export function curveBoundsInto(curve: Curve, lo: Point, hi: Point): void {
  validateCurve(curve);
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  growPoint(lo, hi, at(t0));
  if (t1 > t0) growPoint(lo, hi, at(t1));
  for (let i = 0; i < curve.knots.length; i++) {
    const k = curve.knots[i];
    if (k > t0 && k < t1 && (i === 0 || k !== curve.knots[i - 1])) growPoint(lo, hi, at(k));
  }
  if (!(t1 > t0)) return;

  const p = curve.degree;
  const spans = extractCurveBezierSpans(curve, t0, t1);
  const origin = curve.controlPoints[0];
  for (let s = 0; s < spans.length; s++) {
    const span = spans[s];
    // Include de Casteljau span endpoints directly in case a multiplicity-(p+1) jump occurs on an interior knot.
    const startH = span.poles[0], endH = span.poles[p];
    growPoint(lo, hi, [origin[0] + startH[0] / startH[3], origin[1] + startH[1] / startH[3], origin[2] + startH[2] / startH[3]]);
    growPoint(lo, hi, [origin[0] + endH[0] / endH[3], origin[1] + endH[1] / endH[3], origin[2] + endH[2] / endH[3]]);
    if (p <= 1) continue;
    for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
      solveSpanAxisExtrema(span, axis, p, at, lo, hi);
    }
  }
}

/** Exact axis-aligned bounding box of a NURBS curve over its valid domain. */
export function curveBounds(curve: Curve): EnclosingBounds3 {
  const lo: Point = [Infinity, Infinity, Infinity];
  const hi: Point = [-Infinity, -Infinity, -Infinity];
  curveBoundsInto(curve, lo, hi);
  return { min: lo, max: hi };
}

interface SurfaceBezierPatch {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly nu: number;
  readonly nv: number;
  readonly uniformWeight: boolean;
  readonly poles: readonly (readonly H4[])[];
}

function extractSurfaceBezierPatches(surface: Surface, u0: number, u1: number, v0: number, v1: number): SurfaceBezierPatch[] {
  const pU = surface.degreeU, pV = surface.degreeV;
  const rowsIn = surface.controlPoints.length, colsIn = surface.controlPoints[0].length;
  const origin = surface.controlPoints[0][0];
  let wMax = 0;
  for (let i = 0; i < rowsIn; i++) {
    for (let j = 0; j < colsIn; j++) {
      if (surface.weights[i][j] > wMax) wMax = surface.weights[i][j];
    }
  }
  const wScale = wMax > 0 ? 1 / wMax : 1;

  // Step 1: Refine U knots across every column in parallel.
  let knotsU = surface.knotsU.slice();
  let gridU: H4[][] = new Array(rowsIn);
  for (let i = 0; i < rowsIn; i++) {
    const row: H4[] = new Array(colsIn);
    for (let j = 0; j < colsIn; j++) {
      const q = surface.controlPoints[i][j];
      const w = surface.weights[i][j] * wScale;
      row[j] = [w * (q[0] - origin[0]), w * (q[1] - origin[1]), w * (q[2] - origin[2]), w];
    }
    gridU[i] = row;
  }
  const targetsU = collectDistinctKnotsInDomain(knotsU, u0, u1);
  for (let ti = 0; ti < targetsU.length; ti++) {
    const u = targetsU[ti];
    const need = pU - countEqual(knotsU, u);
    for (let m = 0; m < need; m++) {
      let k: number;
      if (u < u1) {
        k = pU;
        while (k + 1 < gridU.length && knotsU[k + 1] <= u) k++;
      } else {
        k = gridU.length - 1;
        while (k > pU && knotsU[k] >= u) k--;
      }
      const nextGrid: H4[][] = new Array(gridU.length + 1);
      for (let i = 0; i <= gridU.length; i++) {
        if (i <= k - pU) nextGrid[i] = gridU[i];
        else if (i > k) nextGrid[i] = gridU[i - 1];
        else {
          const den = knotsU[i + pU] - knotsU[i];
          const a = den > 0 ? (u - knotsU[i]) / den : 0;
          const b = 1 - a;
          const rPrev = gridU[i - 1], rCurr = gridU[i];
          const nextRow: H4[] = new Array(colsIn);
          for (let j = 0; j < colsIn; j++) {
            const q0 = rPrev[j], q1 = rCurr[j];
            nextRow[j] = [b * q0[0] + a * q1[0], b * q0[1] + a * q1[1], b * q0[2] + a * q1[2], b * q0[3] + a * q1[3]];
          }
          nextGrid[i] = nextRow;
        }
      }
      const nextKnots: number[] = new Array(knotsU.length + 1);
      for (let i = 0; i <= k; i++) nextKnots[i] = knotsU[i];
      nextKnots[k + 1] = u;
      for (let i = k + 1; i < knotsU.length; i++) nextKnots[i + 1] = knotsU[i];
      knotsU = nextKnots;
      gridU = nextGrid;
    }
  }

  // Step 2: Refine V knots across every row in parallel.
  let knotsV = surface.knotsV.slice();
  const rowsRefined = gridU.length;
  let gridUV: H4[][] = gridU;
  const targetsV = collectDistinctKnotsInDomain(knotsV, v0, v1);
  for (let ti = 0; ti < targetsV.length; ti++) {
    const v = targetsV[ti];
    const need = pV - countEqual(knotsV, v);
    const colsNow = gridUV[0].length;
    for (let m = 0; m < need; m++) {
      let k: number;
      if (v < v1) {
        k = pV;
        while (k + 1 < colsNow && knotsV[k + 1] <= v) k++;
      } else {
        k = colsNow - 1;
        while (k > pV && knotsV[k] >= v) k--;
      }
      const nextGrid: H4[][] = new Array(rowsRefined);
      for (let i = 0; i < rowsRefined; i++) nextGrid[i] = new Array(colsNow + 1);
      for (let j = 0; j <= colsNow; j++) {
        if (j <= k - pV) {
          for (let i = 0; i < rowsRefined; i++) nextGrid[i][j] = gridUV[i][j];
        } else if (j > k) {
          for (let i = 0; i < rowsRefined; i++) nextGrid[i][j] = gridUV[i][j - 1];
        } else {
          const den = knotsV[j + pV] - knotsV[j];
          const a = den > 0 ? (v - knotsV[j]) / den : 0;
          const b = 1 - a;
          for (let i = 0; i < rowsRefined; i++) {
            const q0 = gridUV[i][j - 1], q1 = gridUV[i][j];
            nextGrid[i][j] = [b * q0[0] + a * q1[0], b * q0[1] + a * q1[1], b * q0[2] + a * q1[2], b * q0[3] + a * q1[3]];
          }
        }
      }
      const nextKnots: number[] = new Array(knotsV.length + 1);
      for (let j = 0; j <= k; j++) nextKnots[j] = knotsV[j];
      nextKnots[k + 1] = v;
      for (let j = k + 1; j < knotsV.length; j++) nextKnots[j + 1] = knotsV[j];
      knotsV = nextKnots;
      gridUV = nextGrid;
    }
  }

  const colsRefined = gridUV[0].length;
  const patches: SurfaceBezierPatch[] = [];
  for (let ku = pU; ku < rowsRefined; ku++) {
    const ua = knotsU[ku], ub = knotsU[ku + 1];
    if (!(ua >= u0 && ub <= u1 && ub > ua)) continue;
    for (let kv = pV; kv < colsRefined; kv++) {
      const va = knotsV[kv], vb = knotsV[kv + 1];
      if (!(va >= v0 && vb <= v1 && vb > va)) continue;
      const patchPoles: H4[][] = new Array(pU + 1);
      let wMin = Infinity, wPMax = 0;
      for (let i = 0; i <= pU; i++) {
        const row = new Array<H4>(pV + 1);
        for (let j = 0; j <= pV; j++) {
          const hp = gridUV[ku - pU + i][kv - pV + j];
          row[j] = hp;
          if (hp[3] < wMin) wMin = hp[3];
          if (hp[3] > wPMax) wPMax = hp[3];
        }
        patchPoles[i] = row;
      }
      patches.push({
        u0: ua,
        u1: ub,
        v0: va,
        v1: vb,
        nu: pU + 1,
        nv: pV + 1,
        uniformWeight: wPMax - wMin <= 1e-13 * wPMax,
        poles: patchPoles,
      });
    }
  }
  return patches;
}

interface SubpatchNode {
  readonly hw: Float64Array; // 2 * nu * nv: [dir*w*(x - ox), w] per control point
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly bound: number;
  readonly depth: number;
}

function maxHeapPush(heap: SubpatchNode[], node: SubpatchNode): void {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p].bound >= node.bound) break;
    heap[i] = heap[p];
    heap[p] = node;
    i = p;
  }
}

function maxHeapPop(heap: SubpatchNode[]): SubpatchNode {
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let largest = i;
      const l = 2 * i + 1, r = 2 * i + 2;
      if (l < n && heap[l].bound > heap[largest].bound) largest = l;
      if (r < n && heap[r].bound > heap[largest].bound) largest = r;
      if (largest === i) break;
      const tmp = heap[i];
      heap[i] = heap[largest];
      heap[largest] = tmp;
      i = largest;
    }
  }
  return top;
}

function hwUpperBound(hw: Float64Array, offset: number): number {
  let maxVal = -Infinity;
  for (let i = 0; i < hw.length; i += 2) {
    const v = hw[i] / hw[i + 1];
    if (v > maxVal) maxVal = v;
  }
  return offset + maxVal;
}

function splitHwInU(hw: Float64Array, nu: number, nv: number, work: Float64Array): { left: Float64Array; right: Float64Array } {
  const len2 = nu * nv * 2;
  const left = new Float64Array(len2);
  const right = new Float64Array(len2);
  const stride = nv * 2;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const idx = i * stride + j * 2;
      work[i * 2] = hw[idx];
      work[i * 2 + 1] = hw[idx + 1];
    }
    left[j * 2] = work[0];
    left[j * 2 + 1] = work[1];
    right[(nu - 1) * stride + j * 2] = work[(nu - 1) * 2];
    right[(nu - 1) * stride + j * 2 + 1] = work[(nu - 1) * 2 + 1];
    for (let r = 1; r < nu; r++) {
      for (let i = 0; i < nu - r; i++) {
        work[i * 2] = 0.5 * (work[i * 2] + work[(i + 1) * 2]);
        work[i * 2 + 1] = 0.5 * (work[i * 2 + 1] + work[(i + 1) * 2 + 1]);
      }
      left[r * stride + j * 2] = work[0];
      left[r * stride + j * 2 + 1] = work[1];
      right[(nu - 1 - r) * stride + j * 2] = work[(nu - 1 - r) * 2];
      right[(nu - 1 - r) * stride + j * 2 + 1] = work[(nu - 1 - r) * 2 + 1];
    }
  }
  return { left, right };
}

function splitHwInV(hw: Float64Array, nu: number, nv: number, work: Float64Array): { left: Float64Array; right: Float64Array } {
  const len2 = nu * nv * 2;
  const left = new Float64Array(len2);
  const right = new Float64Array(len2);
  const stride = nv * 2;
  for (let i = 0; i < nu; i++) {
    const base = i * stride;
    for (let j = 0; j < nv; j++) {
      work[j * 2] = hw[base + j * 2];
      work[j * 2 + 1] = hw[base + j * 2 + 1];
    }
    left[base] = work[0];
    left[base + 1] = work[1];
    right[base + (nv - 1) * 2] = work[(nv - 1) * 2];
    right[base + (nv - 1) * 2 + 1] = work[(nv - 1) * 2 + 1];
    for (let r = 1; r < nv; r++) {
      for (let j = 0; j < nv - r; j++) {
        work[j * 2] = 0.5 * (work[j * 2] + work[(j + 1) * 2]);
        work[j * 2 + 1] = 0.5 * (work[j * 2 + 1] + work[(j + 1) * 2 + 1]);
      }
      left[base + r * 2] = work[0];
      left[base + r * 2 + 1] = work[1];
      right[base + (nv - 1 - r) * 2] = work[(nv - 1 - r) * 2];
      right[base + (nv - 1 - r) * 2 + 1] = work[(nv - 1 - r) * 2 + 1];
    }
  }
  return { left, right };
}

function chooseSplitAxis(hw: Float64Array, nu: number, nv: number): 'u' | 'v' {
  if (nu <= 1) return 'v';
  if (nv <= 1) return 'u';
  let spanU = 0, spanV = 0;
  const stride = nv * 2;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const idx = i * stride + j * 2;
      const v0 = hw[idx] / hw[idx + 1];
      if (i + 1 < nu) {
        const idxU = (i + 1) * stride + j * 2;
        spanU += Math.abs(hw[idxU] / hw[idxU + 1] - v0);
      }
      if (j + 1 < nv) {
        const idxV = i * stride + (j + 1) * 2;
        spanV += Math.abs(hw[idxV] / hw[idxV + 1] - v0);
      }
    }
  }
  return spanU >= spanV ? 'u' : 'v';
}

interface UvFilter {
  readonly triVerts: Float64Array; // 6 floats per tri: [u0,v0,u1,v1,u2,v2]
  readonly triBoxes: Float64Array; // 4 floats per tri: [uMin,vMin,uMax,vMax] padded
  readonly nTris: number;
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
  readonly boxPad: number;
  readonly strictPad: number;
}

function buildUvFilter(uv: readonly XY[], tris: readonly (readonly [number, number, number])[]): UvFilter | null {
  if (!tris.length || !uv.length) return null;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; i < uv.length; i++) {
    const q = uv[i];
    if (q[0] < uMin) uMin = q[0];
    if (q[0] > uMax) uMax = q[0];
    if (q[1] < vMin) vMin = q[1];
    if (q[1] > vMax) vMax = q[1];
  }
  const uvDiag = Math.max(1e-12, Math.hypot(uMax - uMin, vMax - vMin));
  const boxPad = 1e-7 * uvDiag;
  const triVerts = new Float64Array(tris.length * 6);
  const triBoxes = new Float64Array(tris.length * 4);
  for (let t = 0; t < tris.length; t++) {
    const tr = tris[t];
    const p0 = uv[tr[0]], p1 = uv[tr[1]], p2 = uv[tr[2]];
    const vo = t * 6;
    triVerts[vo] = p0[0]; triVerts[vo + 1] = p0[1];
    triVerts[vo + 2] = p1[0]; triVerts[vo + 3] = p1[1];
    triVerts[vo + 4] = p2[0]; triVerts[vo + 5] = p2[1];
    const bo = t * 4;
    triBoxes[bo] = Math.min(p0[0], p1[0], p2[0]) - boxPad;
    triBoxes[bo + 1] = Math.min(p0[1], p1[1], p2[1]) - boxPad;
    triBoxes[bo + 2] = Math.max(p0[0], p1[0], p2[0]) + boxPad;
    triBoxes[bo + 3] = Math.max(p0[1], p1[1], p2[1]) + boxPad;
  }
  return {
    triVerts,
    triBoxes,
    nTris: tris.length,
    uMin: uMin - boxPad,
    uMax: uMax + boxPad,
    vMin: vMin - boxPad,
    vMax: vMax + boxPad,
    boxPad,
    strictPad: 1e-9 * uvDiag,
  };
}

function uvBoxOverlapsFilter(u0: number, v0: number, u1: number, v1: number, f: UvFilter): boolean {
  if (u1 < f.uMin || u0 > f.uMax || v1 < f.vMin || v0 > f.vMax) return false;
  const boxes = f.triBoxes, verts = f.triVerts, pad = f.boxPad;
  for (let t = 0, bo = 0, vo = 0; t < f.nTris; t++, bo += 4, vo += 6) {
    if (u1 < boxes[bo] || u0 > boxes[bo + 2] || v1 < boxes[bo + 1] || v0 > boxes[bo + 3]) continue;
    const ax = verts[vo], ay = verts[vo + 1];
    const bx = verts[vo + 2], by = verts[vo + 3];
    const cx = verts[vo + 4], cy = verts[vo + 5];
    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area2 === 0) continue;
    const sgn = area2 > 0 ? 1 : -1;
    // 2D SAT: test the 3 outward triangle edge normals against the nearest AABB corner.
    let nx = sgn * (by - ay), ny = -sgn * (bx - ax);
    let qx = nx >= 0 ? u0 : u1, qy = ny >= 0 ? v0 : v1;
    if (nx * (qx - ax) + ny * (qy - ay) > pad * Math.hypot(nx, ny)) continue;

    nx = sgn * (cy - by); ny = -sgn * (cx - bx);
    qx = nx >= 0 ? u0 : u1; qy = ny >= 0 ? v0 : v1;
    if (nx * (qx - bx) + ny * (qy - by) > pad * Math.hypot(nx, ny)) continue;

    nx = sgn * (ay - cy); ny = -sgn * (ax - cx);
    qx = nx >= 0 ? u0 : u1; qy = ny >= 0 ? v0 : v1;
    if (nx * (qx - cx) + ny * (qy - cy) > pad * Math.hypot(nx, ny)) continue;

    return true;
  }
  return false;
}

function pointInsideUvFilter(u: number, v: number, f: UvFilter): boolean {
  if (u < f.uMin || u > f.uMax || v < f.vMin || v > f.vMax) return false;
  const boxes = f.triBoxes, verts = f.triVerts, pad = f.strictPad;
  for (let t = 0, bo = 0, vo = 0; t < f.nTris; t++, bo += 4, vo += 6) {
    if (u < boxes[bo] || u > boxes[bo + 2] || v < boxes[bo + 1] || v > boxes[bo + 3]) continue;
    const ax = verts[vo], ay = verts[vo + 1];
    const bx = verts[vo + 2], by = verts[vo + 3];
    const cx = verts[vo + 4], cy = verts[vo + 5];
    const v0x = cx - ax, v0y = cy - ay;
    const v1x = bx - ax, v1y = by - ay;
    const v2x = u - ax, v2y = v - ay;
    const d00 = v0x * v0x + v0y * v0y;
    const d01 = v0x * v1x + v0y * v1y;
    const d11 = v1x * v1x + v1y * v1y;
    const denom = d00 * d11 - d01 * d01;
    if (!(Math.abs(denom) > 0)) continue;
    const d02 = v0x * v2x + v0y * v2y;
    const d12 = v1x * v2x + v1y * v2y;
    const w0 = (d11 * d02 - d01 * d12) / denom;
    const w1 = (d00 * d12 - d01 * d02) / denom;
    const w2 = 1 - w0 - w1;
    if (w0 >= -pad && w1 >= -pad && w2 >= -pad) return true;
  }
  return false;
}

function polishSurfaceExtremum(
  evInto: (u: number, v: number, out: Float64Array | number[]) => void,
  d1Into: (u: number, v: number, out: Float64Array | number[]) => boolean,
  uStart: number,
  vStart: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  axis: 0 | 1 | 2,
  dir: 1 | -1,
  bestStart: number,
  uvFilter: UvFilter | null,
  lo: Point,
  hi: Point,
): number {
  let u = uStart, v = vStart, best = bestStart;
  const duSpan = u1 - u0, dvSpan = v1 - v0;
  let stepU = 0.05 * duSpan, stepV = 0.05 * dvSpan;
  for (let k = 0; k < SURFACE_POLISH_STEPS; k++) {
    // Coordinate pattern / golden probes in U and V around current witness (safe at flat stationary points & boundary clamping).
    let improved = false;
    const candU0 = Math.max(u0, u - stepU), candU1 = Math.min(u1, u + stepU);
    if (!uvFilter || pointInsideUvFilter(candU0, v, uvFilter)) {
      evInto(candU0, v, _surfEvalTmp);
      growPoint(lo, hi, _surfEvalTmp);
      const val = dir * _surfEvalTmp[axis];
      if (val > best) { best = val; u = candU0; improved = true; }
    }
    if (!uvFilter || pointInsideUvFilter(candU1, v, uvFilter)) {
      evInto(candU1, v, _surfEvalTmp);
      growPoint(lo, hi, _surfEvalTmp);
      const val = dir * _surfEvalTmp[axis];
      if (val > best) { best = val; u = candU1; improved = true; }
    }
    const candV0 = Math.max(v0, v - stepV), candV1 = Math.min(v1, v + stepV);
    if (!uvFilter || pointInsideUvFilter(u, candV0, uvFilter)) {
      evInto(u, candV0, _surfEvalTmp);
      growPoint(lo, hi, _surfEvalTmp);
      const val = dir * _surfEvalTmp[axis];
      if (val > best) { best = val; v = candV0; improved = true; }
    }
    if (!uvFilter || pointInsideUvFilter(u, candV1, uvFilter)) {
      evInto(u, candV1, _surfEvalTmp);
      growPoint(lo, hi, _surfEvalTmp);
      const val = dir * _surfEvalTmp[axis];
      if (val > best) { best = val; v = candV1; improved = true; }
    }
    if (d1Into(u, v, _surfD1Tmp)) {
      const gu = dir * _surfD1Tmp[3 + axis];
      const gv = dir * _surfD1Tmp[6 + axis];
      const norm = Math.hypot(gu * duSpan, gv * dvSpan);
      if (norm > 0) {
        const inv = 1 / norm;
        const nu = Math.max(u0, Math.min(u1, u + gu * duSpan * inv * stepU));
        const nv = Math.max(v0, Math.min(v1, v + gv * dvSpan * inv * stepV));
        if (!uvFilter || pointInsideUvFilter(nu, nv, uvFilter)) {
          evInto(nu, nv, _surfEvalTmp);
          growPoint(lo, hi, _surfEvalTmp);
          const val = dir * _surfEvalTmp[axis];
          if (val > best) { best = val; u = nu; v = nv; improved = true; }
        }
      }
    }
    if (!improved) {
      stepU *= 0.25;
      stepV *= 0.25;
    } else {
      stepU *= 0.5;
      stepV *= 0.5;
    }
  }
  return best;
}

function hasInteriorC0Crease(surface: Surface, dir: 'u' | 'v', t0: number, t1: number): boolean {
  const knots = dir === 'u' ? surface.knotsU : surface.knotsV;
  const degree = dir === 'u' ? surface.degreeU : surface.degreeV;
  const pts = surface.controlPoints;
  const nU = pts.length;
  const nV = pts[0]?.length ?? 0;
  if (degree <= 1) return true;
  const eps = 1e-12 * Math.max(1, Math.abs(t0), Math.abs(t1));
  let i = 0;
  while (i < knots.length) {
    const k = knots[i];
    let mult = 1;
    while (i + mult < knots.length && Math.abs(knots[i + mult] - k) <= eps) mult++;
    if (k > t0 + eps && k < t1 - eps && mult >= degree) {
      // For a multiplicity-p knot, the B-spline interpolates control point index `cpIdx = i - 1`
      // (the end of the left Bézier span and start of the right Bézier span when mult === degree).
      if (mult > degree) return true;
      const cpIdx = i - 1;
      const limit = dir === 'u' ? nU : nV;
      if (cpIdx <= 0 || cpIdx >= limit - 1) return true;
      const crossCount = dir === 'u' ? nV : nU;
      for (let j = 0; j < crossCount; j++) {
        const pPrev = dir === 'u' ? pts[cpIdx - 1][j] : pts[j][cpIdx - 1];
        const pCurr = dir === 'u' ? pts[cpIdx][j] : pts[j][cpIdx];
        const pNext = dir === 'u' ? pts[cpIdx + 1][j] : pts[j][cpIdx + 1];
        const dlx = pCurr[0] - pPrev[0], dly = pCurr[1] - pPrev[1], dlz = pCurr[2] - pPrev[2];
        const drx = pNext[0] - pCurr[0], dry = pNext[1] - pCurr[1], drz = pNext[2] - pCurr[2];
        const lLen = Math.hypot(dlx, dly, dlz);
        const rLen = Math.hypot(drx, dry, drz);
        if (lLen > 1e-12 && rLen > 1e-12) {
          const cosA = (dlx * drx + dly * dry + dlz * drz) / (lLen * rLen);
          if (cosA < 1 - 1e-6) return true;
        }
      }
    }
    i += mult;
  }
  return false;
}

function hwIsMonotone(hw: Float64Array, nu: number, nv: number, checkU: boolean, checkV: boolean): boolean {
  if (!checkU && !checkV) return false;
  let minVal = Infinity, maxVal = -Infinity;
  let minW = Infinity, maxW = -Infinity;
  for (let i = 0; i < hw.length; i += 2) {
    const w = hw[i + 1];
    if (!(w > 0)) return false;
    const v = hw[i] / w;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }
  const c = 0.5 * (minVal + maxVal);
  let minR = Infinity, maxR = -Infinity;
  for (let i = 0; i < hw.length; i += 2) {
    const r = hw[i] - c * hw[i + 1];
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }
  const stride = nv * 2;
  if (checkU && nu >= 2) {
    let minDR = Infinity, maxDR = -Infinity;
    let minDW = Infinity, maxDW = -Infinity;
    for (let i = 0; i < nu - 1; i++) {
      for (let j = 0; j < nv; j++) {
        const idx0 = i * stride + j * 2;
        const idx1 = idx0 + stride;
        const dr = (hw[idx1] - c * hw[idx1 + 1]) - (hw[idx0] - c * hw[idx0 + 1]);
        const dw = hw[idx1 + 1] - hw[idx0 + 1];
        if (dr < minDR) minDR = dr;
        if (dr > maxDR) maxDR = dr;
        if (dw < minDW) minDW = dw;
        if (dw > maxDW) maxDW = dw;
      }
    }
    const rw0 = minR * minDW, rw1 = minR * maxDW, rw2 = maxR * minDW, rw3 = maxR * maxDW;
    const minRW = Math.min(rw0, rw1, rw2, rw3);
    const maxRW = Math.max(rw0, rw1, rw2, rw3);
    const minDrW = minDR >= 0 ? minDR * minW : minDR * maxW;
    const maxDrW = maxDR >= 0 ? maxDR * maxW : maxDR * minW;
    if (minDrW > maxRW || maxDrW < minRW) return true;
  }
  if (checkV && nv >= 2) {
    let minDR = Infinity, maxDR = -Infinity;
    let minDW = Infinity, maxDW = -Infinity;
    for (let i = 0; i < nu; i++) {
      const base = i * stride;
      for (let j = 0; j < nv - 1; j++) {
        const idx0 = base + j * 2;
        const idx1 = idx0 + 2;
        const dr = (hw[idx1] - c * hw[idx1 + 1]) - (hw[idx0] - c * hw[idx0 + 1]);
        const dw = hw[idx1 + 1] - hw[idx0 + 1];
        if (dr < minDR) minDR = dr;
        if (dr > maxDR) maxDR = dr;
        if (dw < minDW) minDW = dw;
        if (dw > maxDW) maxDW = dw;
      }
    }
    const rw0 = minR * minDW, rw1 = minR * maxDW, rw2 = maxR * minDW, rw3 = maxR * maxDW;
    const minRW = Math.min(rw0, rw1, rw2, rw3);
    const maxRW = Math.max(rw0, rw1, rw2, rw3);
    const minDrW = minDR >= 0 ? minDR * minW : minDR * maxW;
    const maxDrW = maxDR >= 0 ? maxDR * maxW : maxDR * minW;
    if (minDrW > maxRW || maxDrW < minRW) return true;
  }
  return false;
}

function optimizeSurfacePatches(
  surface: Surface,
  patches: readonly SurfaceBezierPatch[],
  uvFilter: UvFilter | null,
  lo: Point,
  hi: Point,
): void {
  const evInto = surfaceEvaluatorInto(surface);
  const d1Into = surfaceD1Into(surface);
  const origin = surface.controlPoints[0][0];
  const { u: [domU0, domU1], v: [domV0, domV1] } = surfaceDomain(surface);
  // For trimmed faces, all boundary curves are already enclosed by curveBoundsInto(e.curve),
  // so any interior extremum exceeding boundary bounds must be a stationary point (∇S_axis = 0)
  // in every C¹ parameter direction.
  const pruneMonotoneU = uvFilter !== null && !hasInteriorC0Crease(surface, 'u', domU0, domU1);
  const pruneMonotoneV = uvFilter !== null && !hasInteriorC0Crease(surface, 'v', domV0, domV1);

  // Filter patches against UV trim region (if present) and seed sample witnesses for untrimmed surfaces.
  const activePatches: SurfaceBezierPatch[] = [];
  for (let pi = 0; pi < patches.length; pi++) {
    const patch = patches[pi];
    if (uvFilter && !uvBoxOverlapsFilter(patch.u0, patch.v0, patch.u1, patch.v1, uvFilter)) continue;
    activePatches.push(patch);
    if (!uvFilter) {
      const um = 0.5 * (patch.u0 + patch.u1), vm = 0.5 * (patch.v0 + patch.v1);
      for (let iu = 0; iu < 3; iu++) {
        const u = iu === 0 ? patch.u0 : iu === 1 ? um : patch.u1;
        for (let iv = 0; iv < 3; iv++) {
          const v = iv === 0 ? patch.v0 : iv === 1 ? vm : patch.v1;
          evInto(u, v, _surfEvalTmp);
          growPoint(lo, hi, _surfEvalTmp);
        }
      }
    }
  }
  if (!activePatches.length) return;

  const boxScale = Math.max(
    1,
    Number.isFinite(hi[0] - lo[0]) ? hi[0] - lo[0] : 1,
    Number.isFinite(hi[1] - lo[1]) ? hi[1] - lo[1] : 1,
    Number.isFinite(hi[2] - lo[2]) ? hi[2] - lo[2] : 1,
  );
  const tol = SURFACE_BNB_REL_TOL * boxScale;
  const domUSpan = Math.max(1e-12, domU1 - domU0);
  const domVSpan = Math.max(1e-12, domV1 - domV0);
  const stationaryGradTol = 1e-6 * boxScale;

  for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
    for (let signIdx = 0; signIdx < 2; signIdx++) {
      const dir: 1 | -1 = signIdx === 0 ? 1 : -1;
      const offset = dir * origin[axis];
      let best = dir === 1 ? hi[axis] : -lo[axis];
      const heap: SubpatchNode[] = [];
      let maxNu = 2, maxNv = 2;

      for (let pi = 0; pi < activePatches.length; pi++) {
        const patch = activePatches[pi];
        if (patch.nu === 2 && patch.nv === 2 && patch.uniformWeight) continue; // Exact at 4 corners (already evaluated).
        if (patch.nu > maxNu) maxNu = patch.nu;
        if (patch.nv > maxNv) maxNv = patch.nv;
        const hw = new Float64Array(patch.nu * patch.nv * 2);
        let idx = 0;
        for (let i = 0; i < patch.nu; i++) {
          for (let j = 0; j < patch.nv; j++) {
            const q = patch.poles[i][j];
            hw[idx++] = dir * q[axis];
            hw[idx++] = q[3];
          }
        }
        if ((pruneMonotoneU || pruneMonotoneV) && hwIsMonotone(hw, patch.nu, patch.nv, pruneMonotoneU, pruneMonotoneV)) {
          continue;
        }
        const bound = hwUpperBound(hw, offset);
        if (bound > best + tol) {
          maxHeapPush(heap, { hw, u0: patch.u0, u1: patch.u1, v0: patch.v0, v1: patch.v1, bound, depth: 0 });
        }
      }

      if (!heap.length) continue;
      const work = new Float64Array(Math.max(maxNu, maxNv) * 2);
      let resolvedBound = best;
      let nodes = 0;
      while (heap.length > 0) {
        const top = maxHeapPop(heap);
        if (top.bound <= best + tol) {
          resolvedBound = Math.max(resolvedBound, top.bound);
          break;
        }
        if (nodes >= SURFACE_BNB_MAX_NODES || top.depth >= SURFACE_BNB_MAX_DEPTH) {
          resolvedBound = Math.max(resolvedBound, top.bound);
          continue;
        }
        nodes++;
        const um = 0.5 * (top.u0 + top.u1), vm = 0.5 * (top.v0 + top.v1);
        if (!uvFilter) {
          evInto(um, vm, _surfEvalTmp);
          growPoint(lo, hi, _surfEvalTmp);
          const val = dir * _surfEvalTmp[axis];
          if (val > best) {
            best = polishSurfaceExtremum(evInto, d1Into, um, vm, top.u0, top.u1, top.v0, top.v1, axis, dir, val, null, lo, hi);
          }
        } else if (pointInsideUvFilter(um, vm, uvFilter)) {
          if (d1Into(um, vm, _surfD1Tmp)) {
            const gradU = Math.abs(_surfD1Tmp[3 + axis]) * domUSpan;
            const gradV = Math.abs(_surfD1Tmp[6 + axis]) * domVSpan;
            if ((!pruneMonotoneU || gradU <= stationaryGradTol) && (!pruneMonotoneV || gradV <= stationaryGradTol)) {
              evInto(um, vm, _surfEvalTmp);
              growPoint(lo, hi, _surfEvalTmp);
              const val = dir * _surfEvalTmp[axis];
              if (val > best) best = val;
            }
          }
        }
        if (top.bound <= best + tol) {
          resolvedBound = Math.max(resolvedBound, top.bound);
          continue;
        }
        const firstPatch = activePatches[0];
        const nu = firstPatch.nu, nv = firstPatch.nv;
        const splitAxis = chooseSplitAxis(top.hw, nu, nv);
        if (splitAxis === 'u') {
          const { left, right } = splitHwInU(top.hw, nu, nv, work);
          if ((!uvFilter || uvBoxOverlapsFilter(top.u0, top.v0, um, top.v1, uvFilter))
            && !((pruneMonotoneU || pruneMonotoneV) && hwIsMonotone(left, nu, nv, pruneMonotoneU, pruneMonotoneV))) {
            const bL = hwUpperBound(left, offset);
            if (bL > best + tol) maxHeapPush(heap, { hw: left, u0: top.u0, u1: um, v0: top.v0, v1: top.v1, bound: bL, depth: top.depth + 1 });
          }
          if ((!uvFilter || uvBoxOverlapsFilter(um, top.v0, top.u1, top.v1, uvFilter))
            && !((pruneMonotoneU || pruneMonotoneV) && hwIsMonotone(right, nu, nv, pruneMonotoneU, pruneMonotoneV))) {
            const bR = hwUpperBound(right, offset);
            if (bR > best + tol) maxHeapPush(heap, { hw: right, u0: um, u1: top.u1, v0: top.v0, v1: top.v1, bound: bR, depth: top.depth + 1 });
          }
        } else {
          const { left, right } = splitHwInV(top.hw, nu, nv, work);
          if ((!uvFilter || uvBoxOverlapsFilter(top.u0, top.v0, top.u1, vm, uvFilter))
            && !((pruneMonotoneU || pruneMonotoneV) && hwIsMonotone(left, nu, nv, pruneMonotoneU, pruneMonotoneV))) {
            const bL = hwUpperBound(left, offset);
            if (bL > best + tol) maxHeapPush(heap, { hw: left, u0: top.u0, u1: top.u1, v0: top.v0, v1: vm, bound: bL, depth: top.depth + 1 });
          }
          if ((!uvFilter || uvBoxOverlapsFilter(top.u0, vm, top.u1, top.v1, uvFilter))
            && !((pruneMonotoneU || pruneMonotoneV) && hwIsMonotone(right, nu, nv, pruneMonotoneU, pruneMonotoneV))) {
            const bR = hwUpperBound(right, offset);
            if (bR > best + tol) maxHeapPush(heap, { hw: right, u0: top.u0, u1: top.u1, v0: vm, v1: top.v1, bound: bR, depth: top.depth + 1 });
          }
        }
      }
      const enclosed = Math.max(best, resolvedBound);
      if (dir === 1) {
        if (enclosed > hi[axis]) hi[axis] = enclosed;
      } else {
        const neg = -enclosed;
        if (neg < lo[axis]) lo[axis] = neg;
      }
    }
  }
}

export function surfaceBoundsInto(surface: Surface, lo: Point, hi: Point): void {
  validateSurface(surface);
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const evInto = surfaceEvaluatorInto(surface);
  const uTargets = collectDistinctKnotsInDomain(surface.knotsU, u0, u1);
  const vTargets = collectDistinctKnotsInDomain(surface.knotsV, v0, v1);
  for (let i = 0; i < uTargets.length; i++) {
    for (let j = 0; j < vTargets.length; j++) {
      evInto(uTargets[i], vTargets[j], _surfEvalTmp);
      growPoint(lo, hi, _surfEvalTmp);
    }
  }
  const patches = extractSurfaceBezierPatches(surface, u0, u1, v0, v1);
  if (!patches.length) return;
  optimizeSurfacePatches(surface, patches, null, lo, hi);
}

/** Exact tight enclosing axis-aligned bounding box of a NURBS surface over its valid domain. */
export function surfaceBounds(surface: Surface): EnclosingBounds3 {
  const lo: Point = [Infinity, Infinity, Infinity];
  const hi: Point = [-Infinity, -Infinity, -Infinity];
  surfaceBoundsInto(surface, lo, hi);
  return { min: lo, max: hi };
}

function isPlanarFace(face: BrepFace): boolean {
  if (face.surface.kind === 'facets') return false;
  if (planar(face.surface) !== null) return true;
  if (face.analytic?.kind === 'plane') {
    try {
      return readFaceGeometry(face).kind === 'plane';
    } catch {
      return false;
    }
  }
  return false;
}

function isLinearRuledSurface(surface: Surface): boolean {
  if (surface.degreeV === 1 && surface.controlPoints[0]?.length === 2) {
    for (let i = 0; i < surface.weights.length; i++) {
      if (Math.abs(surface.weights[i][0] - surface.weights[i][1]) > 1e-13 * Math.max(1, surface.weights[i][0])) return false;
    }
    return true;
  }
  if (surface.degreeU === 1 && surface.controlPoints.length === 2) {
    for (let j = 0; j < surface.weights[0].length; j++) {
      if (Math.abs(surface.weights[0][j] - surface.weights[1][j]) > 1e-13 * Math.max(1, surface.weights[0][j])) return false;
    }
    return true;
  }
  return false;
}

function faceBoundaryLoops3(
  face: BrepFace,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  edgePointsById: ReadonlyMap<string, readonly Point[]>,
): Point[][] {
  const loopsOut: Point[][] = [];
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    const ring: Point[] = [];
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const ce = coedgeById.get(loop.coedges[ci]);
      if (!ce) continue;
      const pts = edgePointsById.get(ce.edge);
      if (!pts || pts.length < 2) continue;
      if (ce.sense === 'forward') {
        for (let pi = 0; pi + 1 < pts.length; pi++) ring.push(pts[pi]);
      } else {
        for (let pi = pts.length - 1; pi > 0; pi--) ring.push(pts[pi]);
      }
    }
    if (ring.length >= 3) loopsOut.push(ring);
  }
  return loopsOut;
}

function orthoFrame(dir: Point): { e1: Point; e2: Point } {
  const ref: Point = Math.abs(dir[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(cross(ref, dir));
  return { e1, e2: unit(cross(dir, e1)) };
}

function segmentIntersectionCount2D(ax: number, ay: number, bx: number, by: number, loops: readonly (readonly XY[])[]): number {
  let hits = 0;
  const dx = bx - ax, dy = by - ay;
  for (let li = 0; li < loops.length; li++) {
    const ring = loops[li];
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p0 = ring[i], p1 = ring[(i + 1) % n];
      const cx = p0[0], cy = p0[1], rx = p1[0] - cx, ry = p1[1] - cy;
      const den = dx * ry - dy * rx;
      if (Math.abs(den) <= 1e-14 * (Math.abs(dx) + Math.abs(dy) + 1) * (Math.abs(rx) + Math.abs(ry) + 1)) continue;
      const qx = cx - ax, qy = cy - ay;
      const t = (qx * ry - qy * rx) / den;
      const u = (qx * dy - qy * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u < 1) hits++;
    }
  }
  return hits;
}

function projectLoopsStereographic(
  loops3: readonly (readonly Point[])[],
  center: Point,
  dir: Point,
  e1: Point,
  e2: Point,
): XY[][] {
  const out: XY[][] = [];
  for (let li = 0; li < loops3.length; li++) {
    const r3 = loops3[li];
    const r2: XY[] = [];
    for (let i = 0; i < r3.length; i++) {
      const a = r3[i], b = r3[(i + 1) % r3.length];
      let ua = unit(sub(a, center));
      const ub = unit(sub(b, center));
      const stackPts: Point[] = [ub, ua];
      const stackD: number[] = [0, 0];
      while (stackPts.length > 1) {
        const u0 = stackPts.pop()!;
        const d0 = stackD.pop()!;
        const u1 = stackPts[stackPts.length - 1];
        const minDot = Math.min(dot(u0, dir), dot(u1, dir));
        const chordDot = dot(u0, u1);
        // Subdivide spherical arcs that pass near the antipode or span > ~15deg near it.
        if (d0 < 5 && minDot < -0.92 && chordDot < 0.999) {
          const mid = unit([(u0[0] + u1[0]) * 0.5, (u0[1] + u1[1]) * 0.5, (u0[2] + u1[2]) * 0.5]);
          stackPts.push(mid);
          stackD.push(d0 + 1);
          stackPts.push(u0);
          stackD.push(d0 + 1);
          continue;
        }
        ua = u0;
        const denom = Math.max(1e-12, 1 + dot(ua, dir));
        r2.push([dot(ua, e1) / denom, dot(ua, e2) / denom]);
      }
    }
    if (r2.length >= 3) out.push(r2);
  }
  return out;
}

function spherePointInsideFace(
  pCandDir: Point,
  center: Point,
  radius: number,
  mesh: BrepMesh,
  faceIdx: number,
  loops3: readonly (readonly Point[])[],
): boolean {
  const faceMesh = mesh.faces[faceIdx];
  if (!faceMesh || faceMesh.indexCount < 3 || !loops3.length) return false;
  // Minimum 3D distance check: if extremely close to a boundary sample chord, curveBounds already handles it.
  for (let li = 0; li < loops3.length; li++) {
    const ring = loops3[li];
    for (let i = 0; i < ring.length; i++) {
      const q = unit(sub(ring[i], center));
      if (Math.hypot(q[0] - pCandDir[0], q[1] - pCandDir[1], q[2] - pCandDir[2]) <= 1e-6) return false;
    }
  }
  // Pick a known strictly interior triangle centroid on the face mesh that stays clear of the antipode -pCandDir.
  const P = mesh.positions, X = mesh.indices;
  let bestWitness: Point | null = null;
  let bestScore = -2;
  for (let o = faceMesh.indexOffset; o + 2 < faceMesh.indexOffset + faceMesh.indexCount; o += 3) {
    const a = X[o] * 3, b = X[o + 1] * 3, c = X[o + 2] * 3;
    const mx = (P[a] + P[b] + P[c]) / 3 - center[0];
    const my = (P[a + 1] + P[b + 1] + P[c + 1]) / 3 - center[1];
    const mz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3 - center[2];
    const l = Math.hypot(mx, my, mz);
    if (!(l > 1e-12 * radius)) continue;
    const ux = mx / l, uy = my / l, uz = mz / l;
    const score = ux * pCandDir[0] + uy * pCandDir[1] + uz * pCandDir[2];
    if (score > bestScore) {
      bestScore = score;
      bestWitness = [ux, uy, uz];
    }
  }
  if (!bestWitness || bestScore <= -0.995) return false;
  const { e1, e2 } = orthoFrame(pCandDir);
  const loops2 = projectLoopsStereographic(loops3, center, pCandDir, e1, e2);
  if (!loops2.length) return false;
  const wDenom = 1 + dot(bestWitness, pCandDir);
  let wx = dot(bestWitness, e1) / wDenom;
  let wy = dot(bestWitness, e2) / wDenom;
  // Slightly perturb witness ray if near origin degeneracy.
  if (Math.hypot(wx, wy) < 1e-9) {
    wx = 1e-7;
    wy = 1.37e-7;
  }
  // Check whether any loop vertex lies close to the segment (wx, wy) -> (0, 0); if so try tiny angle jitter.
  const segLen = Math.hypot(wx, wy);
  const ux = -wx / segLen, uy = -wy / segLen;
  for (let li = 0; li < loops2.length; li++) {
    const ring = loops2[li];
    for (let i = 0; i < ring.length; i++) {
      const vx = ring[i][0] - wx, vy = ring[i][1] - wy;
      const crossAbs = Math.abs(ux * vy - uy * vx);
      if (crossAbs < 1e-11 * segLen) {
        wx += 1.23e-9 * segLen;
        wy -= 0.91e-9 * segLen;
        break;
      }
    }
  }
  return segmentIntersectionCount2D(wx, wy, 0, 0, loops2) % 2 === 0;
}

function pointNearFaceMesh(p: Point, mesh: BrepMesh, faceIdx: number, radiusTol: number): boolean {
  const fm = mesh.faces[faceIdx];
  if (!fm) return false;
  const P = mesh.positions, X = mesh.indices;
  const px = p[0], py = p[1], pz = p[2];
  for (let o = fm.indexOffset; o + 2 < fm.indexOffset + fm.indexCount; o += 3) {
    const ia = X[o] * 3, ib = X[o + 1] * 3, ic = X[o + 2] * 3;
    const ax = P[ia], ay = P[ia + 1], az = P[ia + 2];
    const bx = P[ib], by = P[ib + 1], bz = P[ib + 2];
    const cx = P[ic], cy = P[ic + 1], cz = P[ic + 2];
    const maxD = Math.max(
      Math.hypot(bx - ax, by - ay, bz - az),
      Math.hypot(cx - bx, cy - by, cz - bz),
      Math.hypot(ax - cx, ay - cy, az - cz),
    );
    const pad = Math.max(radiusTol, maxD);
    if (
      px < Math.min(ax, bx, cx) - pad || px > Math.max(ax, bx, cx) + pad ||
      py < Math.min(ay, by, cy) - pad || py > Math.max(ay, by, cy) + pad ||
      pz < Math.min(az, bz, cz) - pad || pz > Math.max(az, bz, cz) + pad
    ) continue;
    const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
    if (Math.hypot(px - mx, py - my, pz - mz) <= pad) return true;
  }
  return false;
}

function faceTrianglesOf(mesh: BrepMesh, faceIdx: number, fp: FaceParameters): readonly (readonly [number, number, number])[] {
  if (fp.domain) return fp.domain;
  const fm = mesh.faces[faceIdx];
  if (!fm) return [];
  const tris: [number, number, number][] = [];
  const X = mesh.indices, base = fm.vertexOffset;
  for (let o = fm.indexOffset; o + 2 < fm.indexOffset + fm.indexCount; o += 3) {
    tris.push([X[o] - base, X[o + 1] - base, X[o + 2] - base]);
  }
  return tris;
}

function torusExtremaInto(
  desc: Extract<AnalyticSurfaceDescriptor, { kind: 'torus' }>,
  face: BrepFace,
  fp: FaceParameters | undefined,
  mesh: BrepMesh,
  faceIdx: number,
  lo: Point,
  hi: Point,
): void {
  const c = desc.center, a = unit(desc.axis), R = desc.majorRadius, r = desc.minorRadius;
  const uvFilter = fp?.own ? buildUvFilter(fp.uv, faceTrianglesOf(mesh, faceIdx, fp)) : null;
  for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
    const eAxis: Point = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
    const dotA = dot(eAxis, a);
    const dPerp: Point = [eAxis[0] - dotA * a[0], eAxis[1] - dotA * a[1], eAxis[2] - dotA * a[2]];
    const dLen = len(dPerp);
    if (dLen <= 1e-12) {
      // Axis aligned with coordinate axis: crown extrema span all phi with theta = +-pi/2.
      for (let sgn = -1; sgn <= 1; sgn += 2) {
        const val = c[axis] + sgn * r;
        if ((sgn === 1 && val <= hi[axis]) || (sgn === -1 && val >= lo[axis])) continue;
        // Sample crown along face triangles by checking mesh vertices near crown height.
        const fm = mesh.faces[faceIdx];
        if (!fm) continue;
        const P = mesh.positions;
        for (let k = fm.vertexOffset; k < fm.vertexOffset + fm.vertexCount; k++) {
          const px = P[k * 3], py = P[k * 3 + 1], pz = P[k * 3 + 2];
          const rel: Point = [px - c[0], py - c[1], pz - c[2]];
          const h = dot(rel, a);
          const radial: Point = [rel[0] - h * a[0], rel[1] - h * a[1], rel[2] - h * a[2]];
          const rl = len(radial);
          if (rl > 1e-9 && sgn * dot(rel, eAxis) > 0.7 * r) {
            const uRad = unit(radial);
            const cand: Point = [c[0] + R * uRad[0] + sgn * r * eAxis[0], c[1] + R * uRad[1] + sgn * r * eAxis[1], c[2] + R * uRad[2] + sgn * r * eAxis[2]];
            if (pointNearFaceMesh(cand, mesh, faceIdx, 0.35 * r)) growPoint(lo, hi, cand);
          }
        }
      }
      continue;
    }
    const w = unit(dPerp);
    for (let s1 = -1; s1 <= 1; s1 += 2) {
      for (let s2 = -1; s2 <= 1; s2 += 2) {
        const cand: Point = [
          c[0] + s1 * R * w[0] + s2 * r * eAxis[0],
          c[1] + s1 * R * w[1] + s2 * r * eAxis[1],
          c[2] + s1 * R * w[2] + s2 * r * eAxis[2],
        ];
        if (cand[axis] <= hi[axis] && cand[axis] >= lo[axis]) continue;
        if (uvFilter && face.surface.kind === 'surface') {
          // Verify against nearest mesh seed on the torus surface.
          if (pointNearFaceMesh(cand, mesh, faceIdx, 0.35 * (r + 1e-3 * R))) growPoint(lo, hi, cand);
        } else if (pointNearFaceMesh(cand, mesh, faceIdx, 0.35 * (r + 1e-3 * R))) {
          growPoint(lo, hi, cand);
        }
      }
    }
  }
}

/**
 * Exact enclosing axis-aligned bounding box of a B-rep without underestimating curved edges/surfaces
 * and without over-inflating planar carrier control nets or trimmed-away NURBS regions.
 */
export function brepEnclosingBounds(brep: Brep): EnclosingBounds3 {
  const lo: Point = [Infinity, Infinity, Infinity];
  const hi: Point = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < brep.vertices.length; i++) growPoint(lo, hi, brep.vertices[i].point);
  for (let i = 0; i < brep.edges.length; i++) {
    const e = brep.edges[i];
    if (!pointsWithinBox(e.curve.controlPoints, lo, hi)) curveBoundsInto(e.curve, lo, hi);
  }

  const whole = wholePatchTest(brep);
  const trimSet = new Set<string>();
  const wholeNurbsFaces: BrepFace[] = [];

  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    if (f.surface.kind === 'facets') {
      const P = f.surface.positions;
      for (let k = 0; k + 2 < P.length; k += 3) growPoint(lo, hi, [P[k], P[k + 1], P[k + 2]]);
      continue;
    }
    if (gridWithinBox(f.surface.controlPoints, lo, hi)) continue;
    if (isPlanarFace(f)) continue;
    if (whole(f)) {
      wholeNurbsFaces.push(f);
      continue;
    }
    if (isLinearRuledSurface(f.surface)) continue;
    trimSet.add(f.id);
  }

  for (let i = 0; i < wholeNurbsFaces.length; i++) {
    const f = wholeNurbsFaces[i];
    if (f.surface.kind === 'surface' && !gridWithinBox(f.surface.controlPoints, lo, hi)) {
      surfaceBoundsInto(f.surface, lo, hi);
    }
  }

  if (trimSet.size > 0) {
    const { mesh, parameters } = tessellateBrepWithParameters(brep, { segmentsPerQuarter: 16 }, trimSet);
    const P = mesh.positions;
    for (let k = 0; k + 2 < P.length; k += 3) growPoint(lo, hi, [P[k], P[k + 1], P[k + 2]]);

    const loopById = new Map<string, Brep['loops'][number]>();
    for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
    const coedgeById = new Map<string, Brep['coedges'][number]>();
    for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
    const edgePointsById = new Map<string, Point[]>();
    for (let i = 0; i < mesh.edges.length; i++) {
      const me = mesh.edges[i];
      const pts: Point[] = [];
      for (let k = 0; k + 2 < me.points.length; k += 3) pts.push([me.points[k], me.points[k + 1], me.points[k + 2]]);
      edgePointsById.set(me.edgeId, pts);
    }
    const meshFaceIdxById = new Map<string, number>();
    for (let i = 0; i < mesh.faces.length; i++) meshFaceIdxById.set(mesh.faces[i].faceId, i);
    const faceById = new Map<string, BrepFace>();
    for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);

    for (const faceId of trimSet) {
      const f = faceById.get(faceId);
      if (!f || f.surface.kind !== 'surface') continue;
      if (gridWithinBox(f.surface.controlPoints, lo, hi)) continue;
      const faceIdx = meshFaceIdxById.get(faceId);
      if (faceIdx === undefined) continue;
      const fp = parameters.get(faceId);

      if (f.analytic) {
        const d = f.analytic;
        if (d.kind === 'sphere') {
          const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(f.surface);
          surfaceEvaluatorInto(f.surface)(0.5 * (u0 + u1), 0.5 * (v0 + v1), _surfEvalTmp);
          const midR = Math.hypot(_surfEvalTmp[0] - d.center[0], _surfEvalTmp[1] - d.center[1], _surfEvalTmp[2] - d.center[2]);
          if (Math.abs(midR - d.radius) <= 1e-4 * Math.max(1, d.radius)) {
            const loops3 = faceBoundaryLoops3(f, loopById, coedgeById, edgePointsById);
            for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
              for (let sgn = -1; sgn <= 1; sgn += 2) {
                const candVal = d.center[axis] + sgn * d.radius;
                if ((sgn === 1 && candVal <= hi[axis]) || (sgn === -1 && candVal >= lo[axis])) continue;
                const candDir: Point = [axis === 0 ? sgn : 0, axis === 1 ? sgn : 0, axis === 2 ? sgn : 0];
                if (spherePointInsideFace(candDir, d.center, d.radius, mesh, faceIdx, loops3)) {
                  growPoint(lo, hi, [
                    d.center[0] + d.radius * candDir[0],
                    d.center[1] + d.radius * candDir[1],
                    d.center[2] + d.radius * candDir[2],
                  ]);
                }
              }
            }
            continue;
          }
        } else if (d.kind === 'cone') {
          if (d.radius === 0) {
            if (pointNearFaceMesh(d.origin, mesh, faceIdx, 1e-4 * Math.max(1, len(sub(hi, lo))))) growPoint(lo, hi, d.origin);
          }
          continue;
        } else if (d.kind === 'torus') {
          torusExtremaInto(d, f, fp, mesh, faceIdx, lo, hi);
          continue;
        }
      }

      if (fp?.own) {
        const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(f.surface);
        const uvFilter = buildUvFilter(fp.uv, faceTrianglesOf(mesh, faceIdx, fp));
        if (uvFilter) {
          const patches = extractSurfaceBezierPatches(f.surface, u0, u1, v0, v1);
          optimizeSurfacePatches(f.surface, patches, uvFilter, lo, hi);
        }
      }
    }
  }

  return { min: lo, max: hi };
}
