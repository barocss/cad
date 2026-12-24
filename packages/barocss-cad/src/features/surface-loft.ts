// Surface Loft (layer 3 feature):
// Skinning / lofting through 2+ open or closed 3D curve sections (including mixed topologies such as
// rectangle-to-circle duct transitions) into a strict zero-thickness open (or closed-loop) sheet B-rep
// via Piegl & Tiller global NURBS surface skinning (ruled linear or smooth cubic across sections).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, evaluateSurface, validateCurve, validateSurface } from '../core/math.js';
import { splitCurveAtParameterExact } from '../io/step-nurbs-split.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, checkBrep, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import {
  assertNoCrossingGuideRails,
  assertNoSelfIntersectingCurve,
} from '../brep/rail-validation-internal.js';
import type { Curve, Point, Surface } from '../types.js';

export interface LoftSurfaceSheetOptions {
  readonly id?: string;
  /** 2 or more ordered sections; each section is a connected open chain or closed loop of 3D curves. */
  readonly sections: readonly (readonly Curve[])[];
  /** Optional 1..N guide rail 3D curves (e.g. 3–4 guide rails) for smooth Gordon-blended single-wall skinning (#27846). */
  readonly guides?: readonly Curve[];
  /** Smooth cubic B-spline interpolation across sections (true) or ruled linear transitions (false). */
  readonly smooth?: boolean;
  /** Connect the last section smoothly back to the first section (requires >= 3 sections). */
  readonly closed?: boolean;
  /** Skip cyclic seam re-alignment between sections (used by sweep where stations already carry exact RMF/twist phase). */
  readonly preserveAlignment?: boolean;
  readonly tolerance?: number;
}

export interface LoftSurfaceSheetReport {
  readonly sectionCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedSections: boolean;
  readonly closedLoft: boolean;
  readonly smooth: boolean;
}

export interface LoftSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: LoftSurfaceSheetReport;
}

export class SurfaceLoftError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface loft: ${detail}`, { code: refusal });
    this.name = 'SurfaceLoftError';
  }
}

// ---- Arc-length polyline sampler for a connected curve chain --------------------------------------------

interface ChainSampler {
  readonly closed: boolean;
  readonly totalLength: number;
  evalAt(sNorm: number): Point;
}

function buildChainSampler(curves: readonly Curve[], tol: number): ChainSampler {
  if (!curves.length) throw new SurfaceLoftError('INPUT', 'section has no curves');
  const samplesPerCurve = 64;
  const pts: Point[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = curveDomain(c);
    const startIdx = ci === 0 ? 0 : 1;
    if (ci > 0) {
      const prevEnd = pts[pts.length - 1];
      const nextStart = evaluateCurve(c, t0);
      if (len(sub(prevEnd, nextStart)) > Math.max(tol * 20, 1e-3)) {
        throw new SurfaceLoftError('GEOMETRY', `section curves are disconnected between segment ${ci - 1} and ${ci}`);
      }
    }
    const sampleParams: number[] = [];
    for (let k = 0; k <= samplesPerCurve; k++) {
      sampleParams.push(t0 + ((t1 - t0) * k) / samplesPerCurve);
    }
    for (let ki = 0; ki < c.knots.length; ki++) {
      const kv = c.knots[ki];
      if (kv > t0 + 1e-12 && kv < t1 - 1e-12) sampleParams.push(kv);
    }
    sampleParams.sort((a, b) => a - b);
    const dedupParams: number[] = [];
    for (let k = 0; k < sampleParams.length; k++) {
      if (dedupParams.length === 0 || sampleParams[k] - dedupParams[dedupParams.length - 1] > 1e-12) {
        dedupParams.push(sampleParams[k]);
      }
    }
    for (let k = startIdx; k < dedupParams.length; k++) {
      const p = evaluateCurve(c, dedupParams[k]);
      if (pts.length > 0) {
        total += len(sub(p, pts[pts.length - 1]));
        cumLen.push(total);
      }
      pts.push(p);
    }
  }
  if (!(total > tol * 10)) {
    throw new SurfaceLoftError('GEOMETRY', 'section has zero arc length');
  }
  const closed = len(sub(pts[0], pts[pts.length - 1])) <= Math.max(tol * 20, 1e-3);

  const evalAt = (sNorm: number): Point => {
    const clamped = closed
      ? ((sNorm % 1) + 1) % 1
      : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0, hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const f = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    return add(scale(pts[lo], 1 - f), scale(pts[hi], f));
  };

  return { closed, totalLength: total, evalAt };
}

// ---- Piegl & Tiller global clamped B-spline interpolation -----------------------------------------------

function averagedKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const p = Math.min(degree, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

function evalBasisRow(u: number, degree: number, knots: readonly number[], n: number): number[] {
  const N = new Array<number>(n).fill(0);
  if (u <= knots[0]) { N[0] = 1; return N; }
  if (u >= knots[knots.length - 1]) { N[n - 1] = 1; return N; }
  let span = degree;
  for (let i = degree; i < n; i++) {
    if (u >= knots[i] && u < knots[i + 1]) { span = i; break; }
  }
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  const b = new Array<number>(degree + 1).fill(0);
  b[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? b[r] / denom : 0;
      b[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    b[j] = saved;
  }
  for (let j = 0; j <= degree; j++) {
    N[span - degree + j] = b[j];
  }
  return N;
}

function solveLinear3D(A: number[][], rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i][0], rhs[i][1], rhs[i][2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) {
      throw new SurfaceLoftError('GEOMETRY', 'singular interpolation matrix across loft sections (duplicate or collinear sections)');
    }
    if (piv !== col) {
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c < n + 3; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let c = col; c < n + 3; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => [row[n], row[n + 1], row[n + 2]] as Point);
}

function fitSplinePoles(pts: readonly Point[], params: readonly number[], degree: number): { degree: number; knots: number[]; poles: Point[] } {
  const n = pts.length;
  const p = Math.min(degree, n - 1);
  if (p <= 1) {
    return { degree: 1, knots: [0, ...params, 1], poles: pts.map(q => [q[0], q[1], q[2]] as Point) };
  }
  const knots = averagedKnots(params, p);
  const A = params.map(u => evalBasisRow(u, p, knots, n));
  const poles = solveLinear3D(A, pts);
  // Preserve bit-exact endpoints
  poles[0] = [pts[0][0], pts[0][1], pts[0][2]];
  poles[n - 1] = [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]];
  return { degree: p, knots, poles };
}

function isoCurveFromGrid(
  id: string,
  degree: number,
  knots: readonly number[],
  poles: readonly Point[],
  weights?: readonly number[],
): Curve {
  const c: Curve = {
    kind: 'curve',
    id,
    degree,
    knots: [...knots],
    controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point),
    weights: weights ? [...weights] : poles.map(() => 1),
  };
  validateCurve(c);
  return c;
}

type Homogeneous4D = [number, number, number, number];

interface PatchGrid {
  surface: Surface;
  uCurveStart: Curve; // v = 0
  uCurveEnd: Curve;   // v = 1
  vCurveStart: Curve; // u = 0
  vCurveEnd: Curve;   // u = 1
}

function solveLinear4D(A: number[][], rhs: readonly Homogeneous4D[]): Homogeneous4D[] {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i][0], rhs[i][1], rhs[i][2], rhs[i][3]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) {
      throw new SurfaceLoftError('GEOMETRY', 'singular interpolation matrix across rational loft sections');
    }
    if (piv !== col) {
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c < n + 4; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let c = col; c < n + 4; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => [row[n], row[n + 1], row[n + 2], row[n + 3]]);
}

function normalizeCurveKnots01(c: Curve, newId = c.id): Curve {
  validateCurve(c);
  const p = c.degree;
  const n = c.controlPoints.length;
  const [u0, u1] = curveDomain(c);
  const span = u1 - u0;
  if (!(span > 0) || !Number.isFinite(span)) {
    throw new SurfaceLoftError('INPUT', 'invalid rational section curve knot domain');
  }
  const knots = c.knots.map((k, idx) => {
    if (idx <= p) return 0;
    if (idx >= n) return 1;
    return Math.max(0, Math.min(1, (k - u0) / span));
  });
  return {
    kind: 'curve',
    id: newId,
    degree: p,
    knots,
    controlPoints: c.controlPoints.map(pt => [pt[0], pt[1], pt[2]] as Point),
    weights: [...c.weights],
  };
}

function reverseNormalizedCurve(c: Curve, newId = c.id): Curve {
  const p = c.degree;
  const n = c.controlPoints.length;
  const knots = c.knots.map(k => 1 - k).reverse().map((k, idx) => {
    if (idx <= p) return 0;
    if (idx >= n) return 1;
    return Math.max(0, Math.min(1, k));
  });
  return {
    kind: 'curve',
    id: newId,
    degree: p,
    knots,
    controlPoints: c.controlPoints.slice().reverse().map(pt => [pt[0], pt[1], pt[2]] as Point),
    weights: c.weights.slice().reverse(),
  };
}

function distinctInteriorKnotsWithMultiplicity(knots: readonly number[], degree: number, count: number): { u: number; mult: number }[] {
  const out: { u: number; mult: number }[] = [];
  let i = degree + 1;
  while (i < count) {
    const val = knots[i];
    let last = i;
    while (last + 1 < count && Math.abs(knots[last + 1] - val) <= 1e-12) last++;
    if (val > 1e-11 && val < 1 - 1e-11) {
      out.push({ u: val, mult: last - i + 1 });
    }
    i = last + 1;
  }
  return out;
}

function splitNormalizedCurveAtParameters(c: Curve, splitParams: readonly number[]): Curve[] {
  const sorted = [...splitParams].filter(u => u > 1e-9 && u < 1 - 1e-9).sort((a, b) => a - b);
  if (sorted.length === 0) return [c];
  const pieces: Curve[] = [];
  let rem: Curve = c;
  for (let i = 0; i < sorted.length; i++) {
    const uOrig = sorted[i];
    const [r0, r1] = curveDomain(rem);
    if (!(uOrig > r0 + 1e-10 * (r1 - r0) && uOrig < r1 - 1e-10 * (r1 - r0))) continue;
    const [left, right] = splitCurveAtParameterExact(rem, uOrig, `${c.id}_s${i}`, `${c.id}_rem${i}`);
    pieces.push(normalizeCurveKnots01(left, `${c.id}_s${i}`));
    rem = right;
  }
  pieces.push(normalizeCurveKnots01(rem, `${c.id}_s${sorted.length}`));
  return pieces;
}

function insertHomogeneousKnotOnce(
  knots: readonly number[],
  degree: number,
  hom: readonly Homogeneous4D[],
  u: number,
): { knots: number[]; hom: Homogeneous4D[] } {
  const n = hom.length;
  let span = degree;
  for (let i = degree; i < n; i++) {
    if (u >= knots[i] && u < knots[i + 1]) {
      span = i;
      break;
    }
  }
  let mult = 0;
  for (let i = 0; i < knots.length; i++) {
    if (Math.abs(knots[i] - u) <= 1e-12) mult++;
  }
  const nextHom: Homogeneous4D[] = new Array(n + 1);
  for (let i = 0; i <= span - degree; i++) {
    nextHom[i] = [...hom[i]] as Homogeneous4D;
  }
  for (let i = span - degree + 1; i <= span - mult; i++) {
    const den = knots[i + degree] - knots[i];
    const alpha = den > 1e-15 ? (u - knots[i]) / den : 0;
    const beta = 1 - alpha;
    const prev = hom[i - 1];
    const curr = hom[i];
    nextHom[i] = [
      beta * prev[0] + alpha * curr[0],
      beta * prev[1] + alpha * curr[1],
      beta * prev[2] + alpha * curr[2],
      beta * prev[3] + alpha * curr[3],
    ];
  }
  for (let i = span - mult + 1; i <= n; i++) {
    nextHom[i] = [...hom[i - 1]] as Homogeneous4D;
  }
  const nextKnots = [...knots];
  nextKnots.splice(span + 1, 0, u);
  return { knots: nextKnots, hom: nextHom };
}

function elevateBezierHomogeneous(hom: readonly Homogeneous4D[], fromDeg: number, toDeg: number): Homogeneous4D[] {
  let cur = hom.map(h => [...h] as Homogeneous4D);
  for (let d = fromDeg; d < toDeg; d++) {
    const q = d + 1;
    const next: Homogeneous4D[] = new Array(q + 1);
    next[0] = [...cur[0]] as Homogeneous4D;
    next[q] = [...cur[d]] as Homogeneous4D;
    for (let i = 1; i < q; i++) {
      const a = i / q;
      const b = 1 - a;
      next[i] = [
        a * cur[i - 1][0] + b * cur[i][0],
        a * cur[i - 1][1] + b * cur[i][1],
        a * cur[i - 1][2] + b * cur[i][2],
        a * cur[i - 1][3] + b * cur[i][3],
      ];
    }
    cur = next;
  }
  return cur;
}

function elevateNormalizedCurveDegree(c: Curve, targetDegree: number): Curve {
  if (c.degree === targetDegree) return c;
  const interior = distinctInteriorKnotsWithMultiplicity(c.knots, c.degree, c.controlPoints.length);
  const breaks = [0, ...interior.map(k => k.u), 1];
  const bezSpans = splitNormalizedCurveAtParameters(c, interior.map(k => k.u));
  const elevatedHom: Homogeneous4D[] = [];
  const knots: number[] = [];
  for (let i = 0; i <= targetDegree; i++) knots.push(0);
  for (let s = 0; s < bezSpans.length; s++) {
    const sp = bezSpans[s];
    const hIn: Homogeneous4D[] = sp.controlPoints.map((pt, idx) => {
      const w = sp.weights[idx];
      return [pt[0] * w, pt[1] * w, pt[2] * w, w];
    });
    const hElev = elevateBezierHomogeneous(hIn, sp.degree, targetDegree);
    const startIdx = s === 0 ? 0 : 1;
    for (let idx = startIdx; idx < hElev.length; idx++) {
      elevatedHom.push(hElev[idx]);
    }
    if (s + 1 < bezSpans.length) {
      const kv = breaks[s + 1];
      for (let m = 0; m < targetDegree; m++) knots.push(kv);
    }
  }
  for (let i = 0; i <= targetDegree; i++) knots.push(1);
  const controlPoints: Point[] = elevatedHom.map(h => [h[0] / h[3], h[1] / h[3], h[2] / h[3]]);
  const weights: number[] = elevatedHom.map(h => h[3]);
  const out: Curve = { kind: 'curve', id: c.id, degree: targetDegree, knots, controlPoints, weights };
  validateCurve(out);
  return out;
}

function unifyStripGroupAndSplitC0(stripCurvesBySec: readonly Curve[]): Curve[][] | null {
  const nSec = stripCurvesBySec.length;
  const targetDeg = Math.max(...stripCurvesBySec.map(c => c.degree));
  if (targetDeg < 1 || targetDeg > 5) return null;

  const elevated = stripCurvesBySec.map(c => elevateNormalizedCurveDegree(c, targetDeg));

  // Cluster distinct interior knots within 1e-9 across all sections
  const rawInterior: number[] = [];
  for (const c of elevated) {
    for (const k of distinctInteriorKnotsWithMultiplicity(c.knots, c.degree, c.controlPoints.length)) {
      rawInterior.push(k.u);
    }
  }
  rawInterior.sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const u of rawInterior) {
    if (clusters.length === 0 || u - clusters[clusters.length - 1] > 1e-9) {
      clusters.push(u);
    }
  }

  // Snap near-coincident interior knots to canonical cluster values and find max multiplicity
  const maxMult = new Array<number>(clusters.length).fill(0);
  const snappedCurves: Curve[] = elevated.map(c => {
    const knots = c.knots.map((kv, idx) => {
      if (idx <= c.degree) return 0;
      if (idx >= c.controlPoints.length) return 1;
      for (let ci = 0; ci < clusters.length; ci++) {
        if (Math.abs(kv - clusters[ci]) <= 1e-9) return clusters[ci];
      }
      return kv;
    });
    const list = distinctInteriorKnotsWithMultiplicity(knots, c.degree, c.controlPoints.length);
    for (const item of list) {
      const ci = clusters.findIndex(cl => Math.abs(cl - item.u) <= 1e-9);
      if (ci >= 0 && item.mult > maxMult[ci]) {
        maxMult[ci] = Math.min(targetDeg, item.mult);
      }
    }
    return { ...c, knots };
  });

  const unified: Curve[] = [];
  for (let k = 0; k < nSec; k++) {
    const c = snappedCurves[k];
    let curKnots = [...c.knots];
    let curHom: Homogeneous4D[] = c.controlPoints.map((pt, idx) => {
      const w = c.weights[idx];
      return [pt[0] * w, pt[1] * w, pt[2] * w, w];
    });
    const curMults = distinctInteriorKnotsWithMultiplicity(curKnots, targetDeg, curHom.length);
    for (let ci = 0; ci < clusters.length; ci++) {
      const uVal = clusters[ci];
      const existing = curMults.find(m => Math.abs(m.u - uVal) <= 1e-9)?.mult ?? 0;
      const need = maxMult[ci] - existing;
      for (let ins = 0; ins < need; ins++) {
        const res = insertHomogeneousKnotOnce(curKnots, targetDeg, curHom, uVal);
        curKnots = res.knots;
        curHom = res.hom;
      }
    }
    if (curHom.length > 64) return null;
    const controlPoints: Point[] = [];
    const weights: number[] = [];
    for (const h of curHom) {
      const w = h[3];
      if (!Number.isFinite(w) || w < 1e-6 || w > 1e6) return null;
      controlPoints.push([h[0] / w, h[1] / w, h[2] / w]);
      weights.push(w);
    }
    const cand: Curve = { kind: 'curve', id: c.id, degree: targetDeg, knots: curKnots, controlPoints, weights };
    validateCurve(cand);
    unified.push(cand);
  }

  // Split at shared interior C0 knots (multiplicity >= targetDeg) so every resulting face strip is C1+ smooth everywhere
  const c0Splits = clusters.filter((_, ci) => maxMult[ci] >= targetDeg);
  if (c0Splits.length === 0) {
    return unified.map(c => [c]);
  }
  return unified.map(c => splitNormalizedCurveAtParameters(c, c0Splits));
}

function fitHomogeneousLoftColumn(
  ptsBySec: readonly Point[],
  weightsBySec: readonly number[],
  normV: readonly number[],
  degV: number,
): { degree: number; knots: number[]; poles: Point[]; weights: number[] } {
  const n = ptsBySec.length;
  const p = Math.min(degV, n - 1);
  if (p <= 1) {
    return {
      degree: 1,
      knots: [0, ...normV, 1],
      poles: ptsBySec.map(pt => [pt[0], pt[1], pt[2]] as Point),
      weights: [...weightsBySec],
    };
  }
  const knots = averagedKnots(normV, p);
  const A = normV.map(v => evalBasisRow(v, p, knots, n));
  const homRhs: Homogeneous4D[] = ptsBySec.map((pt, i) => {
    const w = weightsBySec[i];
    return [pt[0] * w, pt[1] * w, pt[2] * w, w];
  });
  const homPoles = solveLinear4D(A, homRhs);
  homPoles[0] = [...homRhs[0]] as Homogeneous4D;
  homPoles[n - 1] = [...homRhs[n - 1]] as Homogeneous4D;
  const minW = Math.min(...weightsBySec);
  const floorW = Math.max(1e-6, 0.1 * minW);
  const allPositive = homPoles.every(h => Number.isFinite(h[3]) && h[3] >= floorW && h[3] <= 1e6);
  if (allPositive) {
    const poles: Point[] = homPoles.map(h => [h[0] / h[3], h[1] / h[3], h[2] / h[3]]);
    poles[0] = [ptsBySec[0][0], ptsBySec[0][1], ptsBySec[0][2]];
    poles[n - 1] = [ptsBySec[n - 1][0], ptsBySec[n - 1][1], ptsBySec[n - 1][2]];
    const weights = homPoles.map(h => h[3]);
    weights[0] = weightsBySec[0];
    weights[n - 1] = weightsBySec[n - 1];
    return { degree: p, knots, poles, weights };
  }

  // Strictly positive log-monotone weight fallback on Greville abscissae when cubic weight ringing would underflow
  const logW = weightsBySec.map(w => Math.log(w));
  const pchipLogW = buildMonotonePchip(normV, logW);
  const poleWeights = Array.from({ length: n }, (_, j) => {
    if (j === 0) return weightsBySec[0];
    if (j === n - 1) return weightsBySec[n - 1];
    let gSum = 0;
    for (let m = 1; m <= p; m++) gSum += knots[j + m];
    return Math.min(1e6, Math.max(1e-6, Math.exp(pchipLogW(gSum / p))));
  });
  const scaledRhs: Point[] = ptsBySec.map((pt, k) => {
    let wEff = 0;
    for (let j = 0; j < n; j++) wEff += A[k][j] * poleWeights[j];
    return [pt[0] * wEff, pt[1] * wEff, pt[2] * wEff];
  });
  const numPoles = solveLinear3D(A, scaledRhs);
  const poles: Point[] = numPoles.map((np, j) => [np[0] / poleWeights[j], np[1] / poleWeights[j], np[2] / poleWeights[j]]);
  poles[0] = [ptsBySec[0][0], ptsBySec[0][1], ptsBySec[0][2]];
  poles[n - 1] = [ptsBySec[n - 1][0], ptsBySec[n - 1][1], ptsBySec[n - 1][2]];
  return { degree: p, knots, poles, weights: poleWeights };
}

function sampleStripChainPoints(strips: readonly Curve[], samplesPerStrip: number, closed: boolean): Point[] {
  const pts: Point[] = [];
  for (let s = 0; s < strips.length; s++) {
    const startJ = s === 0 ? 0 : 1;
    for (let j = startJ; j <= samplesPerStrip; j++) {
      pts.push(evaluateCurve(strips[s], j / samplesPerStrip));
    }
  }
  if (closed && pts.length > 1) {
    pts[pts.length - 1] = [pts[0][0], pts[0][1], pts[0][2]];
  }
  return pts;
}

function tryBuildCompatibleRationalLoftPatches(
  id: string,
  sections: readonly (readonly Curve[])[],
  closedSections: boolean,
  closedLoft: boolean,
  smooth: boolean,
  preserveAlignment: boolean,
  tol: number,
  continuousAlignedSamples: readonly (readonly Point[])[],
): { patches: PatchGrid[][]; uStripCount: number; vSectorCount: number } | null {
  try {
    // Extract initial normalized strip chains per section
    let stripCount = 0;
    const rawStripsBySec: Curve[][] = [];
    if (closedSections) {
      const allSameGe3 = sections.every(sec => sec.length === sections[0].length && sec.length >= 3);
      if (allSameGe3) {
        stripCount = sections[0].length;
        for (const sec of sections) {
          rawStripsBySec.push(sec.map(c => normalizeCurveKnots01(c)));
        }
      } else if (sections.every(sec => sec.length === 1 || sec.length === 4)) {
        stripCount = 4;
        for (const sec of sections) {
          if (sec.length === 4) {
            rawStripsBySec.push(sec.map(c => normalizeCurveKnots01(c)));
          } else {
            const c0 = normalizeCurveKnots01(sec[0]);
            const c0Interior = distinctInteriorKnotsWithMultiplicity(c0.knots, c0.degree, c0.controlPoints.length)
              .filter(k => k.mult >= c0.degree)
              .map(k => k.u);
            const splits = c0Interior.length === 3 ? c0Interior : [0.25, 0.5, 0.75];
            const quarters = splitNormalizedCurveAtParameters(c0, splits);
            if (quarters.length !== 4) return null;
            rawStripsBySec.push(quarters);
          }
        }
      } else {
        return null;
      }
    } else {
      if (!sections.every(sec => sec.length === sections[0].length && sec.length >= 1)) {
        return null;
      }
      stripCount = sections[0].length;
      for (const sec of sections) {
        rawStripsBySec.push(sec.map(c => normalizeCurveKnots01(c)));
      }
    }

    // Align orientation & cyclic strip shift across sections
    const alignedStrips: Curve[][] = [rawStripsBySec[0]];
    const samplesPerStrip = 6;
    const sectionFrame = (pts: readonly Point[]): { centroid: Point; normal: Point | null } => {
      const n = closedSections ? pts.length - 1 : pts.length;
      const count = Math.max(1, n);
      let cx = 0, cy = 0, cz = 0;
      for (let i = 0; i < count; i++) {
        cx += pts[i][0]; cy += pts[i][1]; cz += pts[i][2];
      }
      const centroid: Point = [cx / count, cy / count, cz / count];
      if (!closedSections || count < 3) return { centroid, normal: null };
      let ax = 0, ay = 0, az = 0, r2Max = 0;
      for (let i = 0; i < count; i++) {
        const a = sub(pts[i], centroid);
        const b = sub(pts[(i + 1) % count], centroid);
        r2Max = Math.max(r2Max, dot(a, a));
        const c = cross(a, b);
        ax += c[0]; ay += c[1]; az += c[2];
      }
      const aLen = Math.hypot(ax, ay, az);
      if (aLen <= 1e-8 * Math.max(1e-12, r2Max)) return { centroid, normal: null };
      return { centroid, normal: [ax / aLen, ay / aLen, az / aLen] };
    };
    const transport = (v: Point, nFrom: Point, nTo: Point): Point => {
      const c = dot(nFrom, nTo);
      if (c >= 1 - 1e-12 || c <= -1 + 1e-12) return v;
      const axis = cross(nFrom, nTo);
      const s2 = dot(axis, axis);
      if (s2 <= 1e-24) return v;
      const k = scale(axis, 1 / Math.sqrt(s2));
      return add(add(scale(v, c), scale(cross(k, v), Math.sqrt(s2))), scale(k, dot(k, v) * (1 - c)));
    };

    for (let k = 1; k < rawStripsBySec.length; k++) {
      const cur = rawStripsBySec[k];
      if (preserveAlignment) {
        alignedStrips.push(cur);
        continue;
      }
      const prevSampled = sampleStripChainPoints(alignedStrips[k - 1], samplesPerStrip, closedSections);
      if (!closedSections) {
        const fwdSampled = sampleStripChainPoints(cur, samplesPerStrip, false);
        const revStrips = cur.slice().reverse().map(c => reverseNormalizedCurve(c));
        const revSampled = sampleStripChainPoints(revStrips, samplesPerStrip, false);
        let costFwd = 0, costRev = 0;
        for (let i = 0; i < prevSampled.length; i++) {
          const df = sub(fwdSampled[i], prevSampled[i]);
          const dr = sub(revSampled[i], prevSampled[i]);
          costFwd += dot(df, df);
          costRev += dot(dr, dr);
        }
        alignedStrips.push(costRev + 1e-9 < costFwd ? revStrips : cur);
      } else {
        const prevFrame = sectionFrame(prevSampled);
        const fwdBase = sampleStripChainPoints(cur, samplesPerStrip, true);
        const candFrameFwd = sectionFrame(fwdBase);
        const chord = sub(candFrameFwd.centroid, prevFrame.centroid);
        const chordLen = len(chord);
        const chordDir = chordLen > 1e-9 ? scale(chord, 1 / chordLen) : null;
        let allowedRevs: readonly boolean[] = [false, true];
        const hasNormals = prevFrame.normal !== null && candFrameFwd.normal !== null;
        if (hasNormals) {
          const nPrev = prevFrame.normal!;
          const nCand = candFrameFwd.normal!;
          let consistentFwd: boolean | null = null;
          if (chordDir) {
            const dp = dot(nPrev, chordDir);
            const dc = dot(nCand, chordDir);
            if (Math.abs(dp) > 0.05 && Math.abs(dc) > 0.05) consistentFwd = dp * dc > 0;
          }
          if (consistentFwd === null) {
            const nn = dot(nPrev, nCand);
            if (Math.abs(nn) > 0.05) consistentFwd = nn > 0;
          }
          if (consistentFwd !== null) allowedRevs = [consistentFwd ? false : true];
        }

        let bestStrips: Curve[] | null = null;
        let bestCost = Infinity;
        for (const rev of allowedRevs) {
          const nCand = hasNormals ? (rev ? scale(candFrameFwd.normal!, -1) : candFrameFwd.normal!) : null;
          const useTransport = hasNormals && nCand !== null && dot(prevFrame.normal!, nCand) > -0.9999;
          const prevRel = useTransport
            ? prevSampled.map(p => transport(sub(p, prevFrame.centroid), prevFrame.normal!, nCand!))
            : null;
          for (let shift = 0; shift < stripCount; shift++) {
            const candStrips = Array.from({ length: stripCount }, (_, i) => {
              if (!rev) return cur[(i + shift) % stripCount];
              const srcIdx = (shift - 1 - i + stripCount * 2) % stripCount;
              return reverseNormalizedCurve(cur[srcIdx]);
            });
            const candSampled = sampleStripChainPoints(candStrips, samplesPerStrip, true);
            let cost = 0;
            if (prevRel) {
              for (let i = 0; i < prevSampled.length; i++) {
                const d = sub(sub(candSampled[i], candFrameFwd.centroid), prevRel[i]);
                cost += dot(d, d);
              }
            } else {
              for (let i = 0; i < prevSampled.length; i++) {
                const d = sub(candSampled[i], prevSampled[i]);
                cost += dot(d, d);
              }
            }
            if (cost < bestCost) {
              bestCost = cost;
              bestStrips = candStrips;
            }
          }
        }
        if (!bestStrips) return null;

        // Verify discrete strip shift did not introduce sub-quarter twist relative to 64-shift continuous alignment (e.g. square-to-circle 45 deg offset)
        const contPrev = continuousAlignedSamples[k - 1];
        const contCur = continuousAlignedSamples[k];
        if (contPrev.length === prevSampled.length) {
          let contCost = 0;
          const cfPrev = sectionFrame(contPrev);
          const cfCur = sectionFrame(contCur);
          const useContTr = cfPrev.normal !== null && cfCur.normal !== null && dot(cfPrev.normal, cfCur.normal) > -0.9999;
          for (let i = 0; i < contPrev.length; i++) {
            const d = useContTr
              ? sub(sub(contCur[i], cfCur.centroid), transport(sub(contPrev[i], cfPrev.centroid), cfPrev.normal!, cfCur.normal!))
              : sub(contCur[i], contPrev[i]);
            contCost += dot(d, d);
          }
          if (bestCost > contCost * 1.08 + tol * tol * contPrev.length) {
            return null;
          }
        }
        alignedStrips.push(bestStrips);
      }
    }

    // Unify degree & interior knot basis per initial strip and split shared interior C0 knots into smooth strips
    const nSec = alignedStrips.length;
    const finalStripsBySec: Curve[][] = Array.from({ length: nSec }, () => []);
    for (let s = 0; s < stripCount; s++) {
      const group = alignedStrips.map(sec => sec[s]);
      const splitSubStripsBySec = unifyStripGroupAndSplitC0(group);
      if (!splitSubStripsBySec) return null;
      for (let k = 0; k < nSec; k++) {
        finalStripsBySec[k].push(...splitSubStripsBySec[k]);
      }
    }

    const finalUStripCount = finalStripsBySec[0].length;
    if (finalUStripCount < 1) return null;

    // Partition into V-sectors matching standard loft topology (#4437)
    const vSections: Curve[][][] = [];
    if (!smooth && nSec > 2) {
      const spanCount = closedLoft ? nSec : nSec - 1;
      for (let k = 0; k < spanCount; k++) {
        vSections.push([finalStripsBySec[k], finalStripsBySec[(k + 1) % nSec]]);
      }
    } else if (closedLoft) {
      const wrapped = [...finalStripsBySec, finalStripsBySec[0]];
      const split = Math.floor(nSec / 2);
      vSections.push(wrapped.slice(0, split + 1));
      vSections.push(wrapped.slice(split));
    } else {
      vSections.push(finalStripsBySec);
    }

    const vSectorCount = vSections.length;
    const patches: PatchGrid[][] = [];
    for (let vs = 0; vs < vSectorCount; vs++) {
      const secList = vSections[vs];
      const nV = secList.length;
      const sampledBySec = secList.map(st => sampleStripChainPoints(st, 6, closedSections));
      const paramsV: number[] = [0];
      let totalV = 0;
      for (let k = 1; k < nV; k++) {
        let avgDist = 0;
        for (let u = 0; u < sampledBySec[k].length; u++) {
          avgDist += len(sub(sampledBySec[k][u], sampledBySec[k - 1][u]));
        }
        avgDist /= sampledBySec[k].length;
        if (!(avgDist > tol * 5)) {
          throw new SurfaceLoftError('GEOMETRY', `loft sections ${k - 1} and ${k} are coincident`);
        }
        totalV += avgDist;
        paramsV.push(totalV);
      }
      const normV = paramsV.map(v => v / totalV);
      const degV = smooth ? Math.min(3, nV - 1) : 1;

      const rowPatches: PatchGrid[] = [];
      for (let us = 0; us < finalUStripCount; us++) {
        const refCurve = secList[0][us];
        const actualDegU = refCurve.degree;
        const knotsU = [...refCurve.knots];
        const nPolesU = refCurve.controlPoints.length;

        let knotsV: number[] = [];
        let actualDegV = degV;
        const controlPoints: Point[][] = [];
        const weights: number[][] = [];
        for (let ui = 0; ui < nPolesU; ui++) {
          const colPts = secList.map(sec => sec[us].controlPoints[ui]);
          const colWeights = secList.map(sec => sec[us].weights[ui]);
          const fittedV = fitHomogeneousLoftColumn(colPts, colWeights, normV, degV);
          knotsV = fittedV.knots;
          actualDegV = fittedV.degree;
          controlPoints.push(fittedV.poles);
          weights.push(fittedV.weights);
        }

        const fId = `${id}_f${vs}_${us}`;
        const surface: Surface = {
          kind: 'surface',
          id: fId,
          degreeU: actualDegU,
          degreeV: actualDegV,
          knotsU,
          knotsV,
          controlPoints,
          weights,
        };
        validateSurface(surface);

        const nColsV = controlPoints[0].length;
        const uStartPoles = controlPoints.map(row => row[0]);
        const uStartWeights = weights.map(row => row[0]);
        const uEndPoles = controlPoints.map(row => row[nColsV - 1]);
        const uEndWeights = weights.map(row => row[nColsV - 1]);
        const vStartPoles = controlPoints[0];
        const vStartWeights = weights[0];
        const vEndPoles = controlPoints[nPolesU - 1];
        const vEndWeights = weights[nPolesU - 1];

        rowPatches.push({
          surface,
          uCurveStart: isoCurveFromGrid(`${id}_eu_${vs}_${us}_0`, actualDegU, knotsU, uStartPoles, uStartWeights),
          uCurveEnd: isoCurveFromGrid(`${id}_eu_${vs}_${us}_1`, actualDegU, knotsU, uEndPoles, uEndWeights),
          vCurveStart: isoCurveFromGrid(`${id}_ev_${vs}_${us}_0`, actualDegV, knotsV, vStartPoles, vStartWeights),
          vCurveEnd: isoCurveFromGrid(`${id}_ev_${vs}_${us}_1`, actualDegV, knotsV, vEndPoles, vEndWeights),
        });
      }
      patches.push(rowPatches);
    }

    return { patches, uStripCount: finalUStripCount, vSectorCount };
  } catch (e) {
    if (e instanceof SurfaceLoftError) throw e;
    return null;
  }
}

// ---- Section alignment (zero-twist orientation & seam phase matching) -----------------------------------

interface AlignedSectionsResult {
  readonly samples: Point[][];
  evalAligned(sectionIndex: number, uNorm: number): Point;
}

function alignSectionSamples(
  samplers: readonly ChainSampler[],
  closed: boolean,
  sampleCount: number,
  preserveAlignment = false,
): AlignedSectionsResult {
  const result: Point[][] = [];
  const shiftsUsed: number[] = [];
  const reversedUsed: boolean[] = [];
  const evalOneAt = (s: ChainSampler, shift: number, reverse: boolean, f: number): Point => {
    const t = closed ? (reverse ? shift - f : shift + f) : (reverse ? 1 - f : f);
    return s.evalAt(t);
  };
  const sampleOne = (s: ChainSampler, shift: number, reverse: boolean): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i < sampleCount; i++) {
      out.push(evalOneAt(s, shift, reverse, i / (sampleCount - 1)));
    }
    return out;
  };

  const sectionFrameOf = (pts: readonly Point[]): { centroid: Point; normal: Point | null } => {
    const n = closed ? pts.length - 1 : pts.length;
    const count = Math.max(1, n);
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < count; i++) {
      cx += pts[i][0]; cy += pts[i][1]; cz += pts[i][2];
    }
    const centroid: Point = [cx / count, cy / count, cz / count];
    if (!closed || count < 3) return { centroid, normal: null };
    let ax = 0, ay = 0, az = 0;
    let r2Max = 0;
    for (let i = 0; i < count; i++) {
      const a = sub(pts[i], centroid);
      const b = sub(pts[(i + 1) % count], centroid);
      r2Max = Math.max(r2Max, dot(a, a));
      const c = cross(a, b);
      ax += c[0]; ay += c[1]; az += c[2];
    }
    const aLen = Math.hypot(ax, ay, az);
    if (aLen <= 1e-8 * Math.max(1e-12, r2Max)) return { centroid, normal: null };
    return { centroid, normal: [ax / aLen, ay / aLen, az / aLen] };
  };

  // Minimal SO(3) rotation mapping unit vector nFrom -> nTo (parallel transport of section frame, #4421).
  const transportVec = (v: Point, nFrom: Point, nTo: Point): Point => {
    const c = dot(nFrom, nTo);
    if (c >= 1 - 1e-12) return v;
    if (c <= -1 + 1e-12) return v;
    const axis = cross(nFrom, nTo);
    const s2 = dot(axis, axis);
    if (s2 <= 1e-24) return v;
    const k = scale(axis, 1 / Math.sqrt(s2));
    const sinT = Math.sqrt(s2);
    const kCrossV = cross(k, v);
    const kDotV = dot(k, v);
    return add(add(scale(v, c), scale(kCrossV, sinT)), scale(k, kDotV * (1 - c)));
  };

  result.push(sampleOne(samplers[0], 0, false));
  shiftsUsed.push(0);
  reversedUsed.push(false);
  for (let k = 1; k < samplers.length; k++) {
    if (preserveAlignment) {
      result.push(sampleOne(samplers[k], 0, false));
      shiftsUsed.push(0);
      reversedUsed.push(false);
      continue;
    }
    const prev = result[k - 1];
    const prevFrame = sectionFrameOf(prev);
    const baseCand = sampleOne(samplers[k], 0, false);
    const candFrameFwd = sectionFrameOf(baseCand);
    const chord = sub(candFrameFwd.centroid, prevFrame.centroid);
    const chordLen = len(chord);
    const chordDir = chordLen > 1e-9 ? scale(chord, 1 / chordLen) : null;

    // For closed sections along a curved path (e.g. 90-degree torus/elbow), raw 3D Euclidean distance
    // is invariant to 180-degree section reflection; filter reversals using Newell-normal consistency
    // along the inter-section chord and evaluate seam shift via parallel-transported relative vectors (#4421).
    let allowedRevs: readonly boolean[] = [false, true];
    const hasNormals = closed && prevFrame.normal !== null && candFrameFwd.normal !== null;
    if (hasNormals) {
      const nPrev = prevFrame.normal!;
      const nCand = candFrameFwd.normal!;
      let consistentFwd: boolean | null = null;
      if (chordDir) {
        const dp = dot(nPrev, chordDir);
        const dc = dot(nCand, chordDir);
        if (Math.abs(dp) > 0.05 && Math.abs(dc) > 0.05) {
          consistentFwd = dp * dc > 0;
        }
      }
      if (consistentFwd === null) {
        const nn = dot(nPrev, nCand);
        if (Math.abs(nn) > 0.05) consistentFwd = nn > 0;
      }
      if (consistentFwd !== null) {
        allowedRevs = [consistentFwd ? false : true];
      }
    }

    let bestPts: Point[] = [];
    let bestCost = Infinity;
    let bestShift = 0;
    let bestRev = false;
    const shifts = closed ? 64 : 1;
    for (const rev of allowedRevs) {
      const nCand = hasNormals ? (rev ? scale(candFrameFwd.normal!, -1) : candFrameFwd.normal!) : null;
      const useTransport = hasNormals && nCand !== null && dot(prevFrame.normal!, nCand) > -0.9999;
      const prevRelTransported = useTransport
        ? prev.map(p => transportVec(sub(p, prevFrame.centroid), prevFrame.normal!, nCand!))
        : null;
      for (let si = 0; si < shifts; si++) {
        const shift = si / shifts;
        const cand = sampleOne(samplers[k], shift, rev);
        let cost = 0;
        if (prevRelTransported) {
          for (let i = 0; i < sampleCount; i++) {
            const d = sub(sub(cand[i], candFrameFwd.centroid), prevRelTransported[i]);
            cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
          }
        } else {
          for (let i = 0; i < sampleCount; i++) {
            const d = sub(cand[i], prev[i]);
            cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
          }
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestPts = cand;
          bestShift = shift;
          bestRev = rev;
        }
      }
    }
    result.push(bestPts);
    shiftsUsed.push(bestShift);
    reversedUsed.push(bestRev);
  }
  return {
    samples: result,
    evalAligned: (sectionIndex: number, uNorm: number): Point =>
      evalOneAt(samplers[sectionIndex], shiftsUsed[sectionIndex], reversedUsed[sectionIndex], uNorm),
  };
}

// ---- Guide rail contact, monotone parameter alignment & per-section phase matching (#3677) ---------------

const GOLDEN_RATIO_CONJ = 0.6180339887498949;

function wrapUnit01(u: number): number {
  const w = ((u % 1) + 1) % 1;
  return w >= 1 - 1e-12 ? 0 : w;
}

function closestOnCurvesExact(curves: readonly Curve[], target: Point): number {
  let bestD = Infinity;
  const coarseN = 64;
  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = curveDomain(c);
    let bestT = t0;
    let localBest = Infinity;
    for (let k = 0; k <= coarseN; k++) {
      const t = t0 + ((t1 - t0) * k) / coarseN;
      const d = len(sub(evaluateCurve(c, t), target));
      if (d < localBest) { localBest = d; bestT = t; }
    }
    const step = (t1 - t0) / coarseN;
    let lo = Math.max(t0, bestT - step);
    let hi = Math.min(t1, bestT + step);
    for (let it = 0; it < 20; it++) {
      const m1 = hi - GOLDEN_RATIO_CONJ * (hi - lo);
      const m2 = lo + GOLDEN_RATIO_CONJ * (hi - lo);
      if (len(sub(evaluateCurve(c, m1), target)) < len(sub(evaluateCurve(c, m2), target))) {
        hi = m2;
      } else {
        lo = m1;
      }
    }
    const refined = len(sub(evaluateCurve(c, 0.5 * (lo + hi)), target));
    if (refined < bestD) bestD = refined;
  }
  return bestD;
}

function closestOnAlignedSection(
  evalSec: (u: number) => Point,
  secCurves: readonly Curve[],
  target: Point,
  closed: boolean,
): { readonly u: number; readonly point: Point; readonly dist: number } {
  const coarseN = 128;
  const limit = closed ? coarseN : coarseN + 1;
  let bestU = 0;
  let bestD = Infinity;
  for (let k = 0; k < limit; k++) {
    const u = k / coarseN;
    const d = len(sub(evalSec(u), target));
    if (d < bestD) { bestD = d; bestU = u; }
  }
  const step = 1 / coarseN;
  let lo = closed ? bestU - step : Math.max(0, bestU - step);
  let hi = closed ? bestU + step : Math.min(1, bestU + step);
  for (let it = 0; it < 20; it++) {
    const m1 = hi - GOLDEN_RATIO_CONJ * (hi - lo);
    const m2 = lo + GOLDEN_RATIO_CONJ * (hi - lo);
    const d1 = len(sub(evalSec(closed ? wrapUnit01(m1) : m1), target));
    const d2 = len(sub(evalSec(closed ? wrapUnit01(m2) : m2), target));
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  const uFinal = closed ? wrapUnit01(0.5 * (lo + hi)) : Math.max(0, Math.min(1, 0.5 * (lo + hi)));
  const pt = evalSec(uFinal);
  const dSampler = len(sub(pt, target));
  const dExact = dSampler > 1e-4 ? Math.min(dSampler, closestOnCurvesExact(secCurves, target)) : dSampler;
  return { u: uFinal, point: pt, dist: dExact };
}

function closestGuideToSection(
  evalGuide: (s: number) => Point,
  evalSec: (u: number) => Point,
  secCurves: readonly Curve[],
  closed: boolean,
  sMin: number,
  sMax: number,
): { readonly s: number; readonly u: number; readonly dist: number } {
  const nS = 128;
  const nU = 96;
  const secPts: Point[] = [];
  const secUs: number[] = [];
  const uLimit = closed ? nU : nU + 1;
  for (let j = 0; j < uLimit; j++) {
    const u = j / nU;
    secUs.push(u);
    secPts.push(evalSec(u));
  }
  let bestS = 0.5 * (sMin + sMax);
  let bestU = 0;
  let bestD2 = Infinity;
  for (let i = 0; i <= nS; i++) {
    const s = sMin + ((sMax - sMin) * i) / nS;
    const gp = evalGuide(s);
    for (let j = 0; j < secPts.length; j++) {
      const sp = secPts[j];
      const dx = gp[0] - sp[0], dy = gp[1] - sp[1], dz = gp[2] - sp[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = s;
        bestU = secUs[j];
      }
    }
  }
  let sCur = bestS;
  let uCur = bestU;
  let sRadius = (sMax - sMin) / nS;
  let uRadius = 1 / nU;
  for (let pass = 0; pass < 6; pass++) {
    const secPt = evalSec(uCur);
    let slo = Math.max(sMin, sCur - sRadius);
    let shi = Math.min(sMax, sCur + sRadius);
    for (let it = 0; it < 16; it++) {
      const m1 = shi - GOLDEN_RATIO_CONJ * (shi - slo);
      const m2 = slo + GOLDEN_RATIO_CONJ * (shi - slo);
      if (len(sub(evalGuide(m1), secPt)) < len(sub(evalGuide(m2), secPt))) shi = m2;
      else slo = m1;
    }
    sCur = 0.5 * (slo + shi);

    const gPt = evalGuide(sCur);
    let ulo = closed ? uCur - uRadius : Math.max(0, uCur - uRadius);
    let uhi = closed ? uCur + uRadius : Math.min(1, uCur + uRadius);
    for (let it = 0; it < 16; it++) {
      const m1 = uhi - GOLDEN_RATIO_CONJ * (uhi - ulo);
      const m2 = ulo + GOLDEN_RATIO_CONJ * (uhi - ulo);
      const d1 = len(sub(evalSec(closed ? wrapUnit01(m1) : m1), gPt));
      const d2 = len(sub(evalSec(closed ? wrapUnit01(m2) : m2), gPt));
      if (d1 < d2) uhi = m2;
      else ulo = m1;
    }
    uCur = closed ? wrapUnit01(0.5 * (ulo + uhi)) : Math.max(0, Math.min(1, 0.5 * (ulo + uhi)));
    sRadius *= 0.25;
    uRadius *= 0.25;
  }
  const gp = evalGuide(sCur);
  const dSampler = len(sub(gp, evalSec(uCur)));
  const dExact = dSampler > 1e-4 ? Math.min(dSampler, closestOnCurvesExact(secCurves, gp)) : dSampler;
  return { s: sCur, u: uCur, dist: dExact };
}

/** Fritsch-Carlson C1 monotone cubic interpolation: exact at every xs[m] and strictly monotone everywhere. */
function buildMonotonePchip(xs: readonly number[], ys: readonly number[]): (x: number) => number {
  const n = xs.length;
  if (n <= 2) {
    const x0 = xs[0], x1 = xs[n - 1], y0 = ys[0], y1 = ys[n - 1];
    const span = x1 - x0;
    return (x: number) => (span > 1e-14 ? y0 + ((x - x0) / span) * (y1 - y0) : y0);
  }
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const hi = xs[i + 1] - xs[i];
    h.push(hi);
    d.push(hi > 1e-14 ? (ys[i + 1] - ys[i]) / hi : 0);
  }
  const m = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] > 0 && d[i] > 0) {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    } else {
      m[i] = 0;
    }
  }
  const clampEnd = (slope: number, d0: number) => {
    if (d0 <= 0) return 0;
    if (slope <= 0) return 0;
    if (slope > 3 * d0) return 3 * d0;
    return slope;
  };
  m[0] = clampEnd(((2 * h[0] + h[1]) * d[0] - h[0] * d[1]) / (h[0] + h[1]), d[0]);
  m[n - 1] = clampEnd(((2 * h[n - 2] + h[n - 3]) * d[n - 2] - h[n - 2] * d[n - 3]) / (h[n - 2] + h[n - 3]), d[n - 2]);

  return (x: number): number => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0, hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid;
      else hi = mid;
    }
    if (Math.abs(x - xs[lo]) <= 1e-14) return ys[lo];
    if (Math.abs(x - xs[hi]) <= 1e-14) return ys[hi];
    const span = h[lo];
    const t = (x - xs[lo]) / span;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    return h00 * ys[lo] + h10 * span * m[lo] + h01 * ys[hi] + h11 * span * m[hi];
  };
}

function buildSectionPhaseMap(
  u0List: readonly number[],
  umList: readonly number[],
  closed: boolean,
  sectionIndex: number,
): (u: number) => number {
  const K = u0List.length;
  if (K === 0) return (u: number) => u;
  const order = Array.from({ length: K }, (_, r) => r).sort((a, b) => u0List[a] - u0List[b]);

  if (!closed) {
    // Verify guide rails preserve strict monotonic U order on section m (detects rail crossings).
    for (let k = 1; k < K; k++) {
      if (umList[order[k]] <= umList[order[k - 1]] + 1e-5) {
        throw new SurfaceLoftError(
          'GEOMETRY',
          `guide rails cross or coalesce in U order at section ${sectionIndex}`,
        );
      }
    }
    // Keep open section endpoints 0 -> 0 and 1 -> 1 fixed so boundary edges are never clipped.
    const src: number[] = [0];
    const dst: number[] = [0];
    for (let k = 0; k < K; k++) {
      const s = u0List[order[k]];
      const d = umList[order[k]];
      if (s > 1e-4 && s < 1 - 1e-4 && d > 1e-4 && d < 1 - 1e-4) {
        src.push(s);
        dst.push(d);
      }
    }
    src.push(1);
    dst.push(1);
    return (u: number): number => {
      if (u <= 0) return 0;
      if (u >= 1) return 1;
      for (let k = 0; k < src.length - 1; k++) {
        if (u <= src[k + 1] || k === src.length - 2) {
          const span = src[k + 1] - src[k];
          const f = span > 1e-14 ? (u - src[k]) / span : 0;
          return dst[k] + f * (dst[k + 1] - dst[k]);
        }
      }
      return u;
    };
  }

  // Closed section: periodic piecewise-linear map preserving cyclic orientation & full-loop continuity.
  if (K === 1) {
    const shift = umList[0] - u0List[0];
    return (u: number) => wrapUnit01(u + shift);
  }
  const src: number[] = order.map(r => wrapUnit01(u0List[r]));
  const dstRaw: number[] = order.map(r => wrapUnit01(umList[r]));
  const dst: number[] = [dstRaw[0]];
  for (let k = 1; k < K; k++) {
    let val = dstRaw[k];
    while (val <= dst[0]) val += 1;
    dst.push(val);
  }
  for (let k = 1; k < K; k++) {
    if (dst[k] <= dst[k - 1] + 1e-5 || dst[k] >= dst[0] + 1 - 1e-5) {
      throw new SurfaceLoftError(
        'GEOMETRY',
        `guide rails cross or invert cyclic order at section ${sectionIndex}`,
      );
    }
  }
  src.push(src[0] + 1);
  dst.push(dst[0] + 1);
  return (u: number): number => {
    let uw = wrapUnit01(u);
    if (uw < src[0]) uw += 1;
    for (let k = 0; k < K; k++) {
      if (uw <= src[k + 1] || k === K - 1) {
        const span = src[k + 1] - src[k];
        const f = span > 1e-14 ? (uw - src[k]) / span : 0;
        return wrapUnit01(dst[k] + f * (dst[k + 1] - dst[k]));
      }
    }
    return wrapUnit01(u);
  };
}

/**
 * Lofts through 2+ open or closed 3D section chains into a strict zero-thickness sheet B-rep.
 */
export function loftSurfaceSheet(options: LoftSurfaceSheetOptions): LoftSurfaceSheetResult {
  const id = options.id ?? 'surface_loft';
  if (options.sections.length < 2) {
    throw new SurfaceLoftError('INPUT', 'surface loft requires at least 2 sections');
  }
  const closedLoft = options.closed === true;
  if (closedLoft && options.sections.length < 3) {
    throw new SurfaceLoftError('PARAMETER', 'closed surface loft requires at least 3 sections');
  }
  const smooth = options.smooth === true;

  const allPts = options.sections.flatMap(sec => sec.flatMap(c => c.controlPoints));
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const samplers = options.sections.map(sec => buildChainSampler(sec, tol));
  const closedSections = samplers[0].closed;
  if (samplers.some(s => s.closed !== closedSections)) {
    throw new SurfaceLoftError('INPUT', 'all surface loft sections must be either open or closed (cannot mix open and closed sections)');
  }

  // Partition closed profiles into 4 U-quarters (exact 4 sides for rectangles, 4 90° arcs for circles)
  // so sharp corners stay crisp and there is never a periodic U self-seam.
  const uStripCount = closedSections ? 4 : 1;
  const ptsPerStrip = closedSections ? 7 : 13;
  const totalUSamples = uStripCount * (ptsPerStrip - 1) + 1;
  const alignment = alignSectionSamples(samplers, closedSections, totalUSamples, options.preserveAlignment === true);
  const alignedSections = alignment.samples;

  // Optional multi-rail Gordon guide blending (supports 1..N guide curves, including 3–4+ guide rails, #27846, #3677).
  let effectiveSections = alignedSections;
  let effectiveSmooth = smooth;
  if (options.guides && options.guides.length > 0) {
    if (closedLoft) {
      throw new SurfaceLoftError('PARAMETER', 'guide rails are not supported on closed-loop surface lofts');
    }
    const guides = options.guides;
    for (let r = 0; r < guides.length; r++) {
      try {
        validateCurve(guides[r]);
      } catch (e) {
        throw new SurfaceLoftError('INPUT', `invalid guide curve: ${(e as Error).message}`);
      }
      try {
        assertNoSelfIntersectingCurve(guides[r], `surface loft guide rail #${r + 1}`);
      } catch (e) {
        throw new SurfaceLoftError('GEOMETRY', (e as Error).message);
      }
    }

    const K = guides.length;
    const nOrig = alignedSections.length;
    const contactTol = Math.max(tol * 200, 1e-2);
    const normalizedGuideSamplers: ChainSampler[] = [];
    // Per-guide section contact guide-parameters s_r[m] and section parameters u_r[m].
    const guideSectionS: number[][] = [];
    const guideSectionU: number[][] = [];

    for (let r = 0; r < K; r++) {
      const rawSampler = buildChainSampler([guides[r]], tol);
      const p0 = rawSampler.evalAt(0);
      const p1 = rawSampler.evalAt(1);

      const fwdStart = closestOnAlignedSection(u => alignment.evalAligned(0, u), options.sections[0], p0, closedSections);
      const fwdEnd = closestOnAlignedSection(u => alignment.evalAligned(nOrig - 1, u), options.sections[nOrig - 1], p1, closedSections);
      const revStart = closestOnAlignedSection(u => alignment.evalAligned(0, u), options.sections[0], p1, closedSections);
      const revEnd = closestOnAlignedSection(u => alignment.evalAligned(nOrig - 1, u), options.sections[nOrig - 1], p0, closedSections);

      const fwdMax = Math.max(fwdStart.dist, fwdEnd.dist);
      const revMax = Math.max(revStart.dist, revEnd.dist);
      const isReversed = revMax < fwdMax - 1e-9 || (Math.abs(revMax - fwdMax) <= 1e-9 && revStart.dist + revEnd.dist < fwdStart.dist + fwdEnd.dist - 1e-9);

      const guideSampler: ChainSampler = isReversed
        ? {
          closed: rawSampler.closed,
          totalLength: rawSampler.totalLength,
          evalAt: (sNorm: number) => rawSampler.evalAt(1 - sNorm),
        }
        : rawSampler;
      const startHit = isReversed ? revStart : fwdStart;
      const endHit = isReversed ? revEnd : fwdEnd;

      if (startHit.dist > contactTol) {
        throw new SurfaceLoftError(
          'GEOMETRY',
          `guide rail #${r + 1} does not contact section 0 (gap ${startHit.dist.toFixed(4)} mm > ${contactTol.toFixed(4)} mm)`,
        );
      }
      if (endHit.dist > contactTol) {
        throw new SurfaceLoftError(
          'GEOMETRY',
          `guide rail #${r + 1} does not contact section ${nOrig - 1} (gap ${endHit.dist.toFixed(4)} mm > ${contactTol.toFixed(4)} mm)`,
        );
      }

      const sArr: number[] = new Array<number>(nOrig);
      const uArr: number[] = new Array<number>(nOrig);
      sArr[0] = 0;
      uArr[0] = startHit.u;
      sArr[nOrig - 1] = 1;
      uArr[nOrig - 1] = endHit.u;

      let prevS = 0;
      for (let m = 1; m < nOrig - 1; m++) {
        const hitMid = closestGuideToSection(
          s => guideSampler.evalAt(s),
          u => alignment.evalAligned(m, u),
          options.sections[m],
          closedSections,
          prevS + 1e-5,
          1 - 1e-5,
        );
        if (hitMid.dist > contactTol) {
          throw new SurfaceLoftError(
            'GEOMETRY',
            `guide rail #${r + 1} does not contact intermediate section ${m} (gap ${hitMid.dist.toFixed(4)} mm > ${contactTol.toFixed(4)} mm)`,
          );
        }
        if (!(hitMid.s > prevS + 1e-5 && hitMid.s < 1 - 1e-5)) {
          throw new SurfaceLoftError(
            'GEOMETRY',
            `guide rail #${r + 1} contacts intermediate section ${m} out of monotonic order`,
          );
        }
        sArr[m] = hitMid.s;
        uArr[m] = hitMid.u;
        prevS = hitMid.s;
      }

      normalizedGuideSamplers.push(guideSampler);
      guideSectionS.push(sArr);
      guideSectionU.push(uArr);
    }

    // Refuse crossing guide rails in 3D before blending.
    if (K >= 2) {
      const sampledGuides: Point[][] = normalizedGuideSamplers.map(gs =>
        Array.from({ length: 65 }, (_, k) => gs.evalAt(k / 64)),
      );
      try {
        assertNoCrossingGuideRails(sampledGuides, 'surface loft guide rails');
      } catch (e) {
        throw new SurfaceLoftError('GEOMETRY', (e as Error).message);
      }
    }

    const railU: number[] = guideSectionU.map(uArr => uArr[0]);
    for (let rA = 0; rA < K; rA++) {
      for (let rB = rA + 1; rB < K; rB++) {
        const diff = Math.abs(railU[rA] - railU[rB]);
        const minSep = closedSections ? Math.min(diff, 1 - diff) : diff;
        if (minSep < 1e-4) {
          throw new SurfaceLoftError('GEOMETRY', 'coincident guide rail stations on surface loft section 0');
        }
      }
    }

    // Reparameterize each section m via piecewise-monotone phi_m(u_r(0)) = u_r(m) so phase drift
    // across twisted or dissimilar sections tracks the rails smoothly with zero boundary distortion (#3677).
    const phaseAlignedSections: Point[][] = [];
    for (let m = 0; m < nOrig; m++) {
      const umList = guideSectionU.map(uArr => uArr[m]);
      const phiM = m === 0 ? ((u: number) => u) : buildSectionPhaseMap(railU, umList, closedSections, m);
      const secPts: Point[] = [];
      for (let i = 0; i < totalUSamples; i++) {
        const u = i / (totalUSamples - 1);
        secPts.push(alignment.evalAligned(m, phiM(u)));
      }
      if (closedSections) secPts[totalUSamples - 1] = [secPts[0][0], secPts[0][1], secPts[0][2]];
      phaseAlignedSections.push(secPts);
    }

    // Positive-definite cardinal kernel (periodic on closed sections, Gaussian on open sections).
    const alpha = Math.max(2.0, 0.5 * K);
    const kernel = (du: number): number => {
      if (closedSections) {
        const s = Math.sin(Math.PI * du);
        return Math.exp(-alpha * s * s);
      }
      return Math.exp(-alpha * du * du);
    };
    const solveScalar = (A: number[][], b: number[]): number[] => {
      const n = b.length;
      const M = A.map((row, i) => [...row, b[i]]);
      for (let col = 0; col < n; col++) {
        let piv = col, best = Math.abs(M[col][col]);
        for (let row = col + 1; row < n; row++) if (Math.abs(M[row][col]) > best) { best = Math.abs(M[row][col]); piv = row; }
        if (best < 1e-14) throw new SurfaceLoftError('GEOMETRY', 'coincident guide rail stations on surface loft section 0');
        if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
        const diag = M[col][col];
        for (let c = col; c <= n; c++) M[col][c] /= diag;
        for (let row = 0; row < n; row++) {
          if (row === col) continue;
          const f = M[row][col];
          for (let c = col; c <= n; c++) M[row][c] -= f * M[col][c];
        }
      }
      return M.map(row => row[n]);
    };
    const gram = Array.from({ length: K }, (_, r) => Array.from({ length: K }, (_, s) => kernel(railU[r] - railU[s])));
    const invCols = Array.from({ length: K }, (_, col) => {
      const e = new Array<number>(K).fill(0);
      e[col] = 1;
      return solveScalar(gram, e);
    });
    const weightsAtU = (u: number): number[] => {
      const kv = railU.map(ur => kernel(u - ur));
      const w = new Array<number>(K).fill(0);
      for (let r = 0; r < K; r++) {
        let sum = 0;
        for (let s = 0; s < K; s++) sum += invCols[s][r] * kv[s];
        w[r] = sum;
      }
      return w;
    };

    // Build baseline chord-length V curve for each U sample AND exact per-rail base curve passing through
    // each rail's exact contact points (guaranteeing Delta_r(baseNormV[m]) === 0 at every section, #3677).
    const baseV: number[] = [0];
    let totV = 0;
    for (let k = 1; k < nOrig; k++) {
      let avg = 0;
      for (let i = 0; i < totalUSamples; i++) avg += len(sub(phaseAlignedSections[k][i], phaseAlignedSections[k - 1][i]));
      totV += avg / totalUSamples;
      baseV.push(totV);
    }
    const baseNormV = baseV.map(x => (totV > 1e-12 ? x / totV : 0));
    const baseCols: Curve[] = Array.from({ length: totalUSamples }, (_, i) => {
      const colPts = phaseAlignedSections.map(row => row[i]);
      const fitted = fitSplinePoles(colPts, baseNormV, smooth ? 3 : 1);
      return { kind: 'curve', id: `bc_${i}`, degree: fitted.degree, knots: fitted.knots, controlPoints: fitted.poles, weights: fitted.poles.map(() => 1) };
    });
    const baseRailCurves: Curve[] = Array.from({ length: K }, (_, r) => {
      const railPts = Array.from({ length: nOrig }, (_, m) => alignment.evalAligned(m, guideSectionU[r][m]));
      const fitted = fitSplinePoles(railPts, baseNormV, smooth ? 3 : 1);
      return { kind: 'curve', id: `br_${r}`, degree: fitted.degree, knots: fitted.knots, controlPoints: fitted.poles, weights: fitted.poles.map(() => 1) };
    });

    // Piecewise-monotone mapping baseNormV[m] -> s_r[m] per guide AND interval-aware vGrid
    // that explicitly includes EVERY baseNormV[0..nOrig-1] (#3677).
    const guideParamMaps = Array.from({ length: K }, (_, r) => buildMonotonePchip(baseNormV, guideSectionS[r]));
    const vGrid: number[] = [];
    const targetSamples = Math.max(9, 4 * nOrig + 1);
    for (let m = 0; m < nOrig - 1; m++) {
      const v0 = baseNormV[m];
      const v1 = baseNormV[m + 1];
      const subSteps = Math.max(4, Math.min(16, Math.ceil((v1 - v0) * targetSamples)));
      const startK = m === 0 ? 0 : 1;
      for (let k = startK; k <= subSteps; k++) {
        vGrid.push(k === subSteps ? v1 : v0 + ((v1 - v0) * k) / subSteps);
      }
    }

    const uWeightRows = Array.from({ length: totalUSamples }, (_, i) => weightsAtU(i / (totalUSamples - 1)));
    const blended: Point[][] = [];
    for (let j = 0; j < vGrid.length; j++) {
      const v = vGrid[j];
      const deltas: Point[] = [];
      for (let r = 0; r < K; r++) {
        const sMapped = guideParamMaps[r](v);
        const pGuide = normalizedGuideSamplers[r].evalAt(sMapped);
        const pBase = evaluateCurve(baseRailCurves[r], v);
        deltas.push(sub(pGuide, pBase));
      }
      const row: Point[] = [];
      for (let i = 0; i < totalUSamples; i++) {
        const pBase = evaluateCurve(baseCols[i], v);
        const w = uWeightRows[i];
        let dx = 0, dy = 0, dz = 0;
        for (let r = 0; r < K; r++) {
          dx += w[r] * deltas[r][0];
          dy += w[r] * deltas[r][1];
          dz += w[r] * deltas[r][2];
        }
        row.push([pBase[0] + dx, pBase[1] + dy, pBase[2] + dz]);
      }
      if (closedSections) row[totalUSamples - 1] = [row[0][0], row[0][1], row[0][2]];
      blended.push(row);
    }
    effectiveSections = blended;
    effectiveSmooth = true;
  }

  const hasGuideRails = Boolean(options.guides && options.guides.length > 0);
  const hasNonUnitRationalWeights = !hasGuideRails && options.sections.some(sec =>
    sec.some(c => c.weights.some(w => Math.abs(w - 1) > 1e-12)),
  );
  const rationalGrid = hasNonUnitRationalWeights
    ? tryBuildCompatibleRationalLoftPatches(
        id,
        options.sections,
        closedSections,
        closedLoft,
        effectiveSmooth,
        options.preserveAlignment === true,
        tol,
        alignedSections,
      )
    : null;

  let actualUStripCount = uStripCount;
  let vSectorCount: number;
  const patches: PatchGrid[][] = [];

  if (rationalGrid) {
    actualUStripCount = rationalGrid.uStripCount;
    vSectorCount = rationalGrid.vSectorCount;
    patches.push(...rationalGrid.patches);
  } else {
    // Build V-sectors:
    // - Ruled loft (`!effectiveSmooth`) with 3+ sections: split into one single-span sector per adjacent
    //   section pair so C0 creases become exact B-rep edges instead of multi-span internal kinks (#4437).
    // - Smooth closed loft: 2 sectors (avoiding a V self-seam).
    // - Smooth open loft: 1 sector.
    const vSections: Point[][][] = [];
    if (!effectiveSmooth && effectiveSections.length > 2) {
      const nSec = effectiveSections.length;
      const spanCount = closedLoft ? nSec : nSec - 1;
      for (let k = 0; k < spanCount; k++) {
        vSections.push([effectiveSections[k], effectiveSections[(k + 1) % nSec]]);
      }
    } else if (closedLoft) {
      const wrapped = [...effectiveSections, effectiveSections[0]];
      const split = Math.floor(effectiveSections.length / 2);
      vSections.push(wrapped.slice(0, split + 1));
      vSections.push(wrapped.slice(split));
    } else {
      vSections.push(effectiveSections);
    }

    vSectorCount = vSections.length;

    // Compute chord-length V parameter vectors for each V-sector
    const sectorData = vSections.map(secList => {
      const nV = secList.length;
      const paramsV: number[] = [0];
      let totalV = 0;
      for (let k = 1; k < nV; k++) {
        let avgDist = 0;
        for (let u = 0; u < totalUSamples; u++) {
          avgDist += len(sub(secList[k][u], secList[k - 1][u]));
        }
        avgDist /= totalUSamples;
        if (!(avgDist > tol * 5)) {
          throw new SurfaceLoftError('GEOMETRY', `loft sections ${k - 1} and ${k} are coincident`);
        }
        totalV += avgDist;
        paramsV.push(totalV);
      }
      const normV = paramsV.map(v => v / totalV);
      const degV = effectiveSmooth ? Math.min(3, nV - 1) : 1;
      return { secList, normV, degV };
    });

    // For each (vSector, uStrip), fit the exact tensor-product B-spline surface S(u, v)
    const paramsU = Array.from({ length: ptsPerStrip }, (_, i) => i / (ptsPerStrip - 1));
    const degU = Math.min(3, ptsPerStrip - 1);

    for (let vs = 0; vs < vSectorCount; vs++) {
      const { secList, normV, degV } = sectorData[vs];
      const rowPatches: PatchGrid[] = [];
      for (let us = 0; us < actualUStripCount; us++) {
        const uOffset = us * (ptsPerStrip - 1);
        // Step 1: Fit U-curves for every section in this V-sector
        let knotsU: number[] = [];
        let actualDegU = degU;
        const uPolesBySec: Point[][] = [];
        for (let k = 0; k < secList.length; k++) {
          const stripPts = secList[k].slice(uOffset, uOffset + ptsPerStrip);
          const fitted = fitSplinePoles(stripPts, paramsU, degU);
          knotsU = fitted.knots;
          actualDegU = fitted.degree;
          uPolesBySec.push(fitted.poles);
        }

        // Step 2: Interpolate across V for every U-pole index
        let knotsV: number[] = [];
        let actualDegV = degV;
        const controlPoints: Point[][] = [];
        for (let ui = 0; ui < ptsPerStrip; ui++) {
          const colPts = uPolesBySec.map(row => row[ui]);
          const fittedV = fitSplinePoles(colPts, normV, degV);
          knotsV = fittedV.knots;
          actualDegV = fittedV.degree;
          controlPoints.push(fittedV.poles);
        }
        const weights = controlPoints.map(row => row.map(() => 1));
        const fId = `${id}_f${vs}_${us}`;
        const surface: Surface = {
          kind: 'surface',
          id: fId,
          degreeU: actualDegU,
          degreeV: actualDegV,
          knotsU,
          knotsV,
          controlPoints,
          weights,
        };
        validateSurface(surface);

        const nV = controlPoints[0].length;
        const uStartPoles = controlPoints.map(row => row[0]);
        const uEndPoles = controlPoints.map(row => row[nV - 1]);
        const vStartPoles = controlPoints[0];
        const vEndPoles = controlPoints[ptsPerStrip - 1];

        rowPatches.push({
          surface,
          uCurveStart: isoCurveFromGrid(`${id}_eu_${vs}_${us}_0`, actualDegU, knotsU, uStartPoles),
          uCurveEnd: isoCurveFromGrid(`${id}_eu_${vs}_${us}_1`, actualDegU, knotsU, uEndPoles),
          vCurveStart: isoCurveFromGrid(`${id}_ev_${vs}_${us}_0`, actualDegV, knotsV, vStartPoles),
          vCurveEnd: isoCurveFromGrid(`${id}_ev_${vs}_${us}_1`, actualDegV, knotsV, vEndPoles),
        });
      }
      patches.push(rowPatches);
    }
  }

  const uStationCount = closedSections ? actualUStripCount : actualUStripCount + 1;
  const vStationCount = closedLoft ? vSectorCount : vSectorCount + 1;

  // Assemble exact shared vertices, edges, and faces into a strict sheet B-rep
  const vertices: BrepVertexInput[] = [];
  const vertId = (vk: number, uk: number) => `${id}_v${vk}_${uk}`;
  for (let vk = 0; vk < vStationCount; vk++) {
    for (let uk = 0; uk < uStationCount; uk++) {
      const patch = vk < vSectorCount
        ? (uk < actualUStripCount ? patches[vk][uk] : patches[vk][actualUStripCount - 1])
        : (uk < actualUStripCount ? patches[vSectorCount - 1][uk] : patches[vSectorCount - 1][actualUStripCount - 1]);
      const cp = patch.surface.controlPoints;
      const uIdx = uk < actualUStripCount ? 0 : cp.length - 1;
      const vIdx = vk < vSectorCount ? 0 : cp[0].length - 1;
      const pt = cp[uIdx][vIdx];
      vertices.push({ id: vertId(vk, uk), point: [pt[0], pt[1], pt[2]], tolerance: tol });
    }
  }

  const edges: BrepEdgeInput[] = [];
  const uEdgeId = (vk: number, us: number) => `${id}_eu${vk}_${us}`;
  const vEdgeId = (vs: number, uk: number) => `${id}_ev${vs}_${uk}`;
  const nextU = (us: number) => (closedSections ? (us + 1) % actualUStripCount : us + 1);
  const nextV = (vs: number) => (closedLoft ? (vs + 1) % vSectorCount : vs + 1);

  // U-edges (section boundaries at each V station)
  for (let vk = 0; vk < vStationCount; vk++) {
    for (let us = 0; us < actualUStripCount; us++) {
      const eId = uEdgeId(vk, us);
      const curve = vk < vSectorCount
        ? { ...patches[vk][us].uCurveStart, id: eId }
        : { ...patches[vSectorCount - 1][us].uCurveEnd, id: eId };
      edges.push({ id: eId, curve, vertices: [vertId(vk, us), vertId(vk, nextU(us))], tolerance: tol });
    }
  }

  // V-edges (longitudinal rail boundaries at each U station)
  for (let vs = 0; vs < vSectorCount; vs++) {
    const vNext = nextV(vs);
    for (let uk = 0; uk < uStationCount; uk++) {
      const eId = vEdgeId(vs, uk);
      const curve = uk < actualUStripCount
        ? { ...patches[vs][uk].vCurveStart, id: eId }
        : { ...patches[vs][actualUStripCount - 1].vCurveEnd, id: eId };
      edges.push({ id: eId, curve, vertices: [vertId(vs, uk), vertId(vNext, uk)], tolerance: tol });
    }
  }

  const isClosedSheet = closedSections && closedLoft;

  // For closed periodic lofts (closedSections && closedLoft), verify that forward face normals
  // (∂S/∂u × ∂S/∂v) yield a positive enclosed signed volume; otherwise flip all faces to
  // outward orientation (`sense: 'reversed'` + reversed outer loop traversal) (#4436).
  let flipClosedOrientation = false;
  if (isClosedSheet && vSectorCount > 0 && actualUStripCount > 0) {
    const ref = evaluateSurface(patches[0][0].surface, 0, 0);
    const nSub = 4;
    let signedVol6 = 0;
    for (let vs = 0; vs < vSectorCount; vs++) {
      for (let us = 0; us < actualUStripCount; us++) {
        const surf = patches[vs][us].surface;
        const grid: Point[][] = [];
        for (let iu = 0; iu <= nSub; iu++) {
          const u = iu / nSub;
          const row: Point[] = [];
          for (let iv = 0; iv <= nSub; iv++) {
            const p = evaluateSurface(surf, u, iv / nSub);
            row.push([p[0] - ref[0], p[1] - ref[1], p[2] - ref[2]]);
          }
          grid.push(row);
        }
        for (let iu = 0; iu < nSub; iu++) {
          for (let iv = 0; iv < nSub; iv++) {
            const a = grid[iu][iv];
            const b = grid[iu + 1][iv];
            const c = grid[iu + 1][iv + 1];
            const d = grid[iu][iv + 1];
            signedVol6 += dot(a, cross(b, c)) + dot(a, cross(c, d));
          }
        }
      }
    }
    if (signedVol6 < 0) flipClosedOrientation = true;
  }

  // Faces
  const faces: BrepFaceInput[] = [];
  for (let vs = 0; vs < vSectorCount; vs++) {
    const vNext = nextV(vs);
    for (let us = 0; us < actualUStripCount; us++) {
      const uNext = nextU(us);
      faces.push({
        id: `${id}_f${vs}_${us}`,
        name: `${id}.face${vs}_${us}`,
        surface: patches[vs][us].surface,
        sense: flipClosedOrientation ? 'reversed' : 'forward',
        loops: [{
          kind: 'outer',
          uses: flipClosedOrientation
            ? [
                { edge: vEdgeId(vs, us), sense: 'forward' },
                { edge: uEdgeId(vNext, us), sense: 'forward' },
                { edge: vEdgeId(vs, uNext), sense: 'reversed' },
                { edge: uEdgeId(vs, us), sense: 'reversed' },
              ]
            : [
                { edge: uEdgeId(vs, us), sense: 'forward' },
                { edge: vEdgeId(vs, uNext), sense: 'forward' },
                { edge: uEdgeId(vNext, us), sense: 'reversed' },
                { edge: vEdgeId(vs, us), sense: 'reversed' },
              ],
        }],
      });
    }
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: isClosedSheet, faces }],
  };

  const brep = buildBrep({
    source: { family: 'surface-loft', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new SurfaceLoftError('GEOMETRY', `lofted surface failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      sectionCount: options.sections.length,
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      closedSections,
      closedLoft,
      smooth,
    },
  };
}
