import { BrepError } from '../brep/brep-core.js';
import { thickenFoldCheck } from '../blend/offset-cavity.js';
import { basis, curveDomain, evaluateCurve, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { evaluateSurfaceD2 } from '../core/second-derivatives.js';
import { add, cross, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import { closestPointOnSurface, surfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { CadNurbsLimits } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';

export interface NurbsOffsetSurfaceResult {
  readonly surface: Surface;
  readonly deviationMM: number;
  readonly targetMM: number;
  readonly polesU: number;
  readonly polesV: number;
}

interface KnotBreak {
  readonly at: number;
  readonly mult: number;
}

const MAX_FIT_AXIS_POLES = Math.min(64, CadNurbsLimits.maxAxisPoles);

function knotBreaks(knots: readonly number[], degree: number, count: number): {
  lo: number; hi: number; inner: KnotBreak[];
} {
  const lo = knots[degree], hi = knots[count], eps = 1e-9 * (hi - lo), inner: KnotBreak[] = [];
  let i = degree + 1;
  while (i < count) {
    const val = knots[i];
    let mult = 1;
    while (i + mult < count && knots[i + mult] === val) mult++;
    if (val > lo + eps && val < hi - eps) inner.push({ at: val, mult });
    i += mult;
  }
  return { lo, hi, inner };
}

function cubicKnotsForAxis(
  breaks: { lo: number; hi: number; inner: KnotBreak[] },
  refinements: number,
): number[] {
  const pts = [breaks.lo, ...breaks.inner.map(b => b.at), breaks.hi];
  const out = [breaks.lo, breaks.lo, breaks.lo, breaks.lo];
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = 1; j < refinements; j++) {
      out.push(pts[i] + (pts[i + 1] - pts[i]) * j / refinements);
    }
    if (i + 1 < pts.length - 1) {
      // An interior knot of multiplicity m in base reduces C^(p-m), preserved as cubic C^(3 - min(3, m+1)).
      const mult = Math.min(3, breaks.inner[i].mult + 1);
      for (let m = 0; m < mult; m++) out.push(pts[i + 1]);
    }
  }
  out.push(breaks.hi, breaks.hi, breaks.hi, breaks.hi);
  return out;
}

const grevilleAbscissae = (knots: readonly number[]) =>
  Array.from({ length: knots.length - 4 }, (_, i) => (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3);

function sampleQuarters(values: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < values.length; i++) {
    const a = values[i], b = values[i + 1], d = b - a;
    if (d > 0) out.push(a + 0.25 * d, a + 0.5 * d, a + 0.75 * d);
  }
  return out;
}

function solveCollocation(knots: number[], rows: readonly (readonly Point[])[]): Point[][] {
  const params = grevilleAbscissae(knots), count = params.length;
  const cols = rows[0].length;
  const aMatrix = params.map(u => {
    const { start, values } = basis(knots, 3, count, u);
    const row = new Array<number>(count).fill(0);
    for (let k = 0; k <= 3; k++) row[start + k] = values[k];
    return row;
  });
  const width = 3 * cols;
  const M = aMatrix.map((r, i) => {
    const rhs = new Array<number>(width);
    for (let c = 0; c < cols; c++) {
      rhs[3 * c] = rows[i][c][0];
      rhs[3 * c + 1] = rows[i][c][1];
      rhs[3 * c + 2] = rows[i][c][2];
    }
    return [...r, ...rhs];
  });
  for (let c = 0; c < count; c++) {
    let piv = c;
    for (let r = c + 1; r < count; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (!(Math.abs(M[c][c]) > 1e-300)) {
      throw new BrepError('INPUT', 'STEP: OFFSET_SURFACE NURBS fit is singular (not supported yet)');
    }
    for (let r = 0; r < count; r++) {
      if (r === c || M[r][c] === 0) continue;
      const factor = M[r][c] / M[c][c];
      for (let k = c; k < count + width; k++) M[r][k] -= factor * M[c][k];
    }
  }
  return M.map((r, i) =>
    Array.from({ length: cols }, (_, c) => [
      r[count + 3 * c] / r[i],
      r[count + 3 * c + 1] / r[i],
      r[count + 3 * c + 2] / r[i],
    ] as Point),
  );
}

function offsetPointAt(
  surface: Surface,
  distance: number,
  u: number,
  v: number,
  dom: { u: readonly [number, number]; v: readonly [number, number] },
): Point {
  let d = evaluateSurfaceD2(surface, u, v);
  let crossVec = cross(d.du, d.dv);
  let scaleRef = Math.max(1e-30, len(d.du) * len(d.dv));
  if (!(len(crossVec) > 1e-12 * scaleRef)) {
    const spanU = dom.u[1] - dom.u[0], spanV = dom.v[1] - dom.v[0];
    const su = u <= dom.u[0] + 1e-9 * spanU ? dom.u[0] + 1e-6 * spanU : u >= dom.u[1] - 1e-9 * spanU ? dom.u[1] - 1e-6 * spanU : u;
    const sv = v <= dom.v[0] + 1e-9 * spanV ? dom.v[0] + 1e-6 * spanV : v >= dom.v[1] - 1e-9 * spanV ? dom.v[1] - 1e-6 * spanV : v;
    d = evaluateSurfaceD2(surface, su, sv);
    crossVec = cross(d.du, d.dv);
    scaleRef = Math.max(1e-30, len(d.du) * len(d.dv));
    if (!(len(crossVec) > 1e-12 * scaleRef)) {
      throw new BrepError('INPUT', 'STEP: OFFSET_SURFACE NURBS basis has a singular normal (not supported yet)');
    }
    const baseAtRequested = evaluateSurfaceD2(surface, u, v).point;
    return add(baseAtRequested, scale(unit(crossVec), distance));
  }
  return add(d.point, scale(unit(crossVec), distance));
}

function verifyNurbsOffsetRegularity(surface: Surface, distance: number, faceLabel: string): void {
  const dom = surfaceDomain(surface);
  try {
    thickenFoldCheck(surface, faceLabel, Math.min(0, distance), Math.max(0, distance));
  } catch (err) {
    if (err instanceof BrepError) {
      const cleaned = err.message.replace(/^B-rep:\s*/, '').replace(/^CAPABILITY:\s*(?:shell:\s*)?/, '');
      const tagged = cleaned.includes('[OFFSET_FOLDS]') ? cleaned : `[OFFSET_FOLDS] ${cleaned}`;
      throw new BrepError('INPUT', `STEP: ${tagged} (not supported yet)`);
    }
    throw err;
  }
  const n = 24;
  for (let i = 1; i < n; i++) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * i / n;
    for (let j = 1; j < n; j++) {
      const v = dom.v[0] + (dom.v[1] - dom.v[0]) * j / n;
      const d = evaluateSurfaceD2(surface, u, v);
      const crossLen = len(cross(d.du, d.dv));
      if (!(crossLen > 1e-12 * Math.max(1e-30, len(d.du) * len(d.dv)))) {
        throw new BrepError('INPUT', `STEP: OFFSET_SURFACE NURBS basis has a singular interior normal (${faceLabel}, not supported yet)`);
      }
      try {
        const curv = evaluateSurfaceCurvature(surface, u, v);
        for (const kappa of curv.principalCurvaturesPer) {
          if (distance * kappa >= 1 - 1e-6) {
            throw new BrepError(
              'INPUT',
              `STEP: [OFFSET_FOLDS] OFFSET_SURFACE NURBS basis folds over center of curvature on ${faceLabel} (not supported yet)`,
            );
          }
        }
      } catch (err) {
        if (err instanceof BrepError) throw err;
      }
    }
  }
}

/**
 * Fits a smooth single cubic NURBS approximation of a STEP B-spline OFFSET_SURFACE within tolerance
 * while enforcing curvature fold bounds and disclosing measured approximation deviation.
 */
export function buildNurbsOffsetSurface(
  basisSurface: Surface,
  distance: number,
  faceLabel: string,
  targetTolerance?: number,
): NurbsOffsetSurfaceResult {
  verifyNurbsOffsetRegularity(basisSurface, distance, faceLabel);
  const dom = surfaceDomain(basisSurface);
  const uBreaks = knotBreaks(basisSurface.knotsU, basisSurface.degreeU, basisSurface.controlPoints.length);
  const vBreaks = knotBreaks(basisSurface.knotsV, basisSurface.degreeV, basisSurface.controlPoints[0].length);
  let extent = Math.abs(distance);
  for (const row of basisSurface.controlPoints) for (const pt of row) for (const c of pt) extent = Math.max(extent, Math.abs(c));
  const scaleTol = 1e-6 * Math.max(1, extent);
  const target = targetTolerance !== undefined && targetTolerance > 0
    ? Math.min(targetTolerance * 0.25, scaleTol)
    : scaleTol;

  let ru = 2, rv = 2;
  let lastFit: NurbsOffsetSurfaceResult | null = null;
  for (let round = 0; round < 8; round++) {
    const ku = cubicKnotsForAxis(uBreaks, ru);
    const kv = cubicKnotsForAxis(vBreaks, rv);
    const nu = ku.length - 4, nv = kv.length - 4;
    if (nu > MAX_FIT_AXIS_POLES || nv > MAX_FIT_AXIS_POLES || nu * nv > CadNurbsLimits.maxSurfacePoles) break;
    const gu = grevilleAbscissae(ku), gv = grevilleAbscissae(kv);
    const pts = gu.map(u => gv.map(v => offsetPointAt(basisSurface, distance, u, v, dom)));
    const stepU = solveCollocation(ku, pts);
    const transposed = gv.map((_, j) => stepU.map(row => row[j]));
    const stepV = solveCollocation(kv, transposed);
    const controlPoints = stepU.map((_, i) => stepV.map(row => row[i]));
    const weights = controlPoints.map(row => row.map(() => 1));
    const fitted: Surface = {
      kind: 'surface',
      id: `${basisSurface.id}_off`,
      degreeU: 3,
      degreeV: 3,
      knotsU: ku,
      knotsV: kv,
      controlPoints,
      weights,
    };
    const ev = surfaceEvaluator(fitted);
    const rawU = sampleQuarters(gu), rawV = sampleQuarters(gv);
    const pickStride = (arr: readonly number[], maxCount: number) => {
      if (arr.length <= maxCount) return arr;
      const out: number[] = [];
      for (let i = 0; i < maxCount; i++) out.push(arr[Math.floor((i * (arr.length - 1)) / (maxCount - 1))]);
      return out;
    };
    const checkU = pickStride(rawU, 36), checkV = pickStride(rawV, 36);
    let maxDev = 0;
    for (const u of checkU) {
      for (const v of checkV) {
        const d = len(sub(offsetPointAt(basisSurface, distance, u, v, dom), ev(u, v)));
        if (d > maxDev) maxDev = d;
      }
    }
    lastFit = { surface: fitted, deviationMM: maxDev, targetMM: target, polesU: nu, polesV: nv };
    if (maxDev <= target) return lastFit;
    const canU = cubicKnotsForAxis(uBreaks, ru * 2).length - 4 <= MAX_FIT_AXIS_POLES;
    const canV = cubicKnotsForAxis(vBreaks, rv * 2).length - 4 <= MAX_FIT_AXIS_POLES;
    if (!canU && !canV) break;
    if (canU) ru *= 2;
    if (canV) rv *= 2;
  }
  if (lastFit && targetTolerance !== undefined && lastFit.deviationMM <= targetTolerance * 0.5) {
    return lastFit;
  }
  throw new BrepError(
    'INPUT',
    `STEP: [APPROX_TOLERANCE_NOT_MET] OFFSET_SURFACE NURBS fit on ${faceLabel} exceeded tolerance (deviation ${lastFit?.deviationMM ?? Infinity} mm > target ${target} mm, not supported yet)`,
  );
}

/** Verifies boundary curve endpoints and samples lie within tolerance of a fitted NURBS offset surface. */
export function checkNurbsOffsetBoundary(
  offsetSurface: Surface,
  deviationMM: number,
  curve: Curve,
  vertices: readonly [Point, Point],
  unpinnedEnds: readonly [Point, Point] | undefined,
  tolerance: number,
  face: string,
  edge: string,
): void {
  const limit = tolerance + Math.max(1e-9, deviationMM * 1.05);
  const grid = surfaceSeedGrid(offsetSurface, 32);
  const distToSurface = (p: Point) => closestPointOnSurface(offsetSurface, p, { grid }).distance;
  for (const pt of vertices) {
    if (!(distToSurface(pt) <= limit)) {
      throw new BrepError('GEOMETRY', `STEP: OFFSET_SURFACE edge ${edge} is separated from its surface (${face})`);
    }
  }
  if (unpinnedEnds) {
    for (const pt of unpinnedEnds) {
      if (!(distToSurface(pt) <= limit)) {
        throw new BrepError('GEOMETRY', `STEP: OFFSET_SURFACE edge ${edge} is separated from its surface (${face})`);
      }
    }
  }
  const [t0, t1] = curveDomain(curve);
  for (let i = 1; i < 8; i++) {
    const pt = evaluateCurve(curve, t0 + (t1 - t0) * i / 8);
    if (!(distToSurface(pt) <= limit)) {
      throw new BrepError('GEOMETRY', `STEP: OFFSET_SURFACE edge ${edge} is separated from its surface (${face})`);
    }
  }
}
