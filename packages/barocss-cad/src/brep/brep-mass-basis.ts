import { compressedChordRules, type SpanRule } from './compressed-edge-stations.js';
import { sub } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';

export function accumulateLocalScalar(I: number[], x: number, y: number, z: number, n0: number, n1: number, n2: number, w: number) {
  const nx = n0 * w, ny = n1 * w, nz = n2 * w;
  const x2 = x * x, y2 = y * y, z2 = z * z;
  I[0] += x * nx; I[1] += x2 / 2 * nx; I[2] += y2 / 2 * ny; I[3] += z2 / 2 * nz;
  I[4] += x2 * x / 3 * nx; I[5] += y2 * y / 3 * ny; I[6] += z2 * z / 3 * nz;
  I[7] += x2 * y / 2 * nx; I[8] += x2 * z / 2 * nx; I[9] += y2 * z / 2 * ny;
}
export function ruledChordRules(surface: Surface, alongV: boolean, rule: SpanRule) {
  const degree = alongV ? surface.degreeV : surface.degreeU, transverse = alongV ? surface.degreeU : surface.degreeV;
  if (transverse !== 1 || (degree !== 2 && degree !== 3)) return;
  const transverseCount = alongV ? surface.weights.length : surface.weights[0].length;
  if (transverseCount !== 2) return;
  const count = alongV ? surface.weights[0].length : surface.weights.length;
  if (count <= 3 || count > 13) return;
  const point = (i: number, j: number) => alongV ? surface.controlPoints[j][i] : surface.controlPoints[i][j];
  const weight = (i: number, j: number) => alongV ? surface.weights[j][i] : surface.weights[i][j];
  const offset = sub(point(0, 1), point(0, 0)), controlPoints: Point[] = [], weights: number[] = [];
  for (let i = 0; i < count; i++) {
    const p = point(i, 0);
    if (weight(i, 0) !== weight(i, 1) || sub(point(i, 1), p).some((value, j) => value !== offset[j])) return;
    controlPoints.push(p);
    weights.push(weight(i, 0));
  }
  return compressedChordRules({ degree, knots: alongV ? surface.knotsV : surface.knotsU, controlPoints, weights }, rule);
}

/** One span's basis values N and first derivatives D (p + 1 each) at every Gauss point, and its first pole index. */
export interface SpanBasis { first: number; length: number; N: Float64Array; D: Float64Array; weights: readonly number[] }
export function spanBases(knots: readonly number[], p: number, edges: readonly number[], rule: SpanRule, mapped?: SpanRule[]): SpanBasis[] {
  const out: SpanBasis[] = [], left = new Float64Array(p + 1), right = new Float64Array(p + 1), ndu = new Float64Array((p + 1) * (p + 1));
  for (let a = 0; a + 1 < edges.length; a++) {
    const t0 = edges[a], length = edges[a + 1] - t0;
    const { x, w } = mapped?.[a] ?? rule;
    let k = p; while (k + 1 < knots.length - p - 1 && knots[k + 1] <= t0) k++;
    const N = new Float64Array(x.length * (p + 1)), D = new Float64Array(x.length * (p + 1));
    for (let g = 0; g < x.length; g++) basisDerivatives(knots, p, k, t0 + length * x[g], left, right, ndu, N, D, g * (p + 1));
    out.push({ first: k - p, length, N, D, weights: w });
  }
  return out;
}
/**
 * The p + 1 nonzero B-spline basis values at t in knot span k (knots[k] ≤ t < knots[k + 1]) and their first
 * derivatives, written at N[o…], D[o…] (the NURBS Book's triangle of ndu, then N′ from the degree p − 1 values).
 */
export function basisDerivatives(knots: readonly number[], p: number, k: number, t: number, left: Float64Array, right: Float64Array, ndu: Float64Array, N: Float64Array, D: Float64Array, o: number): void {
  const w = p + 1;
  ndu[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - knots[k + 1 - j]; right[j] = knots[k + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j * w + r] = right[r + 1] + left[j - r];
      const temp = ndu[r * w + j - 1] / ndu[j * w + r];
      ndu[r * w + j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j * w + j] = saved;
  }
  for (let r = 0; r <= p; r++) N[o + r] = ndu[r * w + p];
  // N′(i, p) = p N(i, p − 1)/(u(i+p) − u(i)) − p N(i+1, p − 1)/(u(i+p+1) − u(i+1)), i = k − p + r; the degree p − 1
  // values of i = k − p + 1 + s are ndu[s][p − 1].
  for (let r = 0; r <= p; r++) {
    const i = k - p + r;
    let d = 0;
    if (r > 0) { const den = knots[i + p] - knots[i]; if (den > 0) d += p * ndu[(r - 1) * w + p - 1] / den; }
    if (r < p) { const den = knots[i + p + 1] - knots[i + 1]; if (den > 0) d -= p * ndu[r * w + p - 1] / den; }
    D[o + r] = d;
  }
}
/** At Gauss point i in u of a non-rational span pair: stride-3 column sums Σ_r N_r P and Σ_r N′_r P. */
export function uSumsPoly(P: Float64Array, nv: number, ru: number, cv: number, p: number, q: number, N: Float64Array, D: Float64Array, i: number, R: Float64Array, Ru: Float64Array): void {
  const o = i * (p + 1), stride = 3 * nv;
  for (let s = 0; s <= q; s++) {
    let x = 0, y = 0, z = 0, xu = 0, yu = 0, zu = 0;
    for (let r = 0, at = 3 * (ru * nv + cv + s); r <= p; r++, at += stride) {
      const n = N[o + r], d = D[o + r], px = P[at], py = P[at + 1], pz = P[at + 2];
      x += n * px; y += n * py; z += n * pz;
      xu += d * px; yu += d * py; zu += d * pz;
    }
    const k = 3 * s;
    R[k] = x; R[k + 1] = y; R[k + 2] = z;
    Ru[k] = xu; Ru[k + 1] = yu; Ru[k + 2] = zu;
  }
}
/** At Gauss point j in v of a non-rational patch: exact polynomial point & partials (w ≡ 1, wu ≡ 0, wv ≡ 0), into I. */
export function patchPointPoly(I: number[], R: Float64Array, Ru: Float64Array, N: Float64Array, D: Float64Array, j: number, q: number, weight: number): void {
  const o = j * (q + 1);
  let px = 0, py = 0, pz = 0, ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0;
  for (let s = 0, k = 0; s <= q; s++, k += 3) {
    const n = N[o + s], d = D[o + s], rx = R[k], ry = R[k + 1], rz = R[k + 2];
    px += n * rx; py += n * ry; pz += n * rz;
    ux += n * Ru[k]; uy += n * Ru[k + 1]; uz += n * Ru[k + 2];
    vx += d * rx; vy += d * ry; vz += d * rz;
  }
  const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
  accumulateLocalScalar(I, px, py, pz, n0, n1, n2, weight);
  I[10] += Math.hypot(n0, n1, n2) * Math.abs(weight);
}
/** At Gauss point i in u of a span pair: for each pole column s of the v span, Σ_r N_r Pw and Σ_r N′_r Pw (homogeneous). */
export function uSums(Pw: Float64Array, nv: number, ru: number, cv: number, p: number, q: number, N: Float64Array, D: Float64Array, i: number, R: Float64Array, Ru: Float64Array): void {
  const o = i * (p + 1), stride = 4 * nv;
  for (let s = 0; s <= q; s++) {
    let x = 0, y = 0, z = 0, w = 0, xu = 0, yu = 0, zu = 0, wu = 0;
    for (let r = 0, at = 4 * (ru * nv + cv + s); r <= p; r++, at += stride) {
      const n = N[o + r], d = D[o + r], px = Pw[at], py = Pw[at + 1], pz = Pw[at + 2], pw = Pw[at + 3];
      x += n * px; y += n * py; z += n * pz; w += n * pw;
      xu += d * px; yu += d * py; zu += d * pz; wu += d * pw;
    }
    const k = 4 * s;
    R[k] = x; R[k + 1] = y; R[k + 2] = z; R[k + 3] = w;
    Ru[k] = xu; Ru[k + 1] = yu; Ru[k + 2] = zu; Ru[k + 3] = wu;
  }
}
/** At Gauss point j in v: the surface point and its partials (the quotient rule from the homogeneous sums), into I. */
export function patchPoint(I: number[], R: Float64Array, Ru: Float64Array, N: Float64Array, D: Float64Array, j: number, q: number, weight: number): void {
  const o = j * (q + 1);
  let x = 0, y = 0, z = 0, w = 0, xu = 0, yu = 0, zu = 0, wu = 0, xv = 0, yv = 0, zv = 0, wv = 0;
  for (let s = 0, k = 0; s <= q; s++, k += 4) {
    const n = N[o + s], d = D[o + s], rx = R[k], ry = R[k + 1], rz = R[k + 2], rw = R[k + 3];
    x += n * rx; y += n * ry; z += n * rz; w += n * rw;
    xu += n * Ru[k]; yu += n * Ru[k + 1]; zu += n * Ru[k + 2]; wu += n * Ru[k + 3];
    xv += d * rx; yv += d * ry; zv += d * rz; wv += d * rw;
  }
  const px = x / w, py = y / w, pz = z / w;
  const ux = (xu - px * wu) / w, uy = (yu - py * wu) / w, uz = (zu - pz * wu) / w, vx = (xv - px * wv) / w, vy = (yv - py * wv) / w, vz = (zv - pz * wv) / w;
  const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
  // The projected point is already local. Re-adding and subtracting the origin would lose bits again.
  accumulateLocalScalar(I, px, py, pz, n0, n1, n2, weight);
  I[10] += Math.hypot(n0, n1, n2) * Math.abs(weight);
}
/** A knot vector's distinct values inside the domain, ends included. */
export function spans(knots: readonly number[], range: readonly number[]): number[] {
  const out = [range[0]];
  for (const k of knots) if (k > out[out.length - 1] && k < range[1]) out.push(k);
  out.push(range[1]);
  return out;
}

