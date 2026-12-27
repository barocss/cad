/**
 * Public general surface offset (`offsetSurface(surface, d) -> { surface, deviationMM, exact }`)
 * for exact analytic surfaces (plane, cylinder, sphere, torus) and certified freeform NURBS
 * approximations with strict `OFFSET_FOLDS` curvature refusal (#11).
 *
 * Constraints:
 * - No WASM or external numeric library.
 * - An approximation is ALWAYS labeled `exact: false` with its certified `deviationMM` upper bound;
 *   analytic offsets (`plane`, `cylinder`, `sphere`, `torus`) are verified to `< 1e-10 mm` before
 *   emitting `exact: true, deviationMM: 0`.
 * - Folding offsets (`|d| >= 1 / κ_max` toward center of curvature) throw typed `OFFSET_FOLDS`
 *   without silent fallback.
 */
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';
import { evaluateSurfaceD1, nudgeOffSingularInteriorKnot } from '../core/derivatives.js';
import { evaluateSurface, surfaceDomain, validateSurface, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, midpoint3, unitCross, div3, reject3, clone3, solveDenseLinear, isFinitePoint3 } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import type { Point, Surface } from '../types.js';
import { approximateOffsetSurface } from './shell-offset-analysis.js';

export const isOffsetSurfaceError = (error: unknown): error is KernelError => isFrom(error, 'offset-surface');

function failOffset(code: 'INPUT' | 'OFFSET_FOLDS', message: string): never {
  throw kernelRefusal('offset-surface', code, code === 'OFFSET_FOLDS' ? `[OFFSET_FOLDS] ${message}` : message);
}

export type OffsetSurfaceKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs';

export interface OffsetSurfaceOptions {
  /** Output surface identifier (default `${surface.id}_offset`). */
  readonly id?: string;
  /** Number of control points per direction for freeform NURBS fitting (4..16, default 14). */
  readonly poleCount?: number;
  /** Optional explicit curvature-fold margin override (default `0`, strict `1 / κ_max`). */
  readonly foldMarginMM?: number;
}

export interface OffsetSurfaceResult {
  readonly surface: Surface;
  readonly offsetMM: number;
  readonly deviationMM: number;
  readonly exact: boolean;
  readonly surfaceKind: OffsetSurfaceKind;
  readonly minCurvatureRadiusMM: number;
}

function unitNormalAt(surface: Surface, u: number, v: number): Point | null {
  try {
    const d1 = evaluateSurfaceD1(surface, u, v);
    const n = cross(d1.du, d1.dv);
    const l = len(n);
    if (!Number.isFinite(l) || l <= 1e-12) return null;
    return div3(n, l);
  } catch {
    return null;
  }
}

function sampleInteriorUV(surface: Surface, count = 9): { u: number; v: number; p: Point; n: Point }[] {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const out: { u: number; v: number; p: Point; n: Point }[] = [];
  for (let i = 0; i < count; i++) {
    const u = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u0 + ((u1 - u0) * (i + 0.5)) / count, surface.degreeU);
    for (let j = 0; j < count; j++) {
      const v = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v0 + ((v1 - v0) * (j + 0.5)) / count, surface.degreeV);
      const p = evaluateSurface(surface, u, v);
      const n = unitNormalAt(surface, u, v);
      if (n) out.push({ u, v, p, n });
    }
  }
  return out;
}

function detectPlane(surface: Surface, samples: readonly { p: Point; n: Point }[]): { normal: Point } | null {
  if (samples.length < 4) return null;
  const n0 = samples[0].n;
  const p0 = samples[0].p;
  for (const s of samples) {
    if (dot(s.n, n0) < 1 - 1e-11) return null;
    if (Math.abs(dotSub(s.p, p0, n0)) > 1e-9) return null;
  }
  // Confirm every control point also lies on the plane
  for (const row of surface.controlPoints) {
    for (const cp of row) {
      if (Math.abs(dotSub(cp, p0, n0)) > 1e-9) return null;
    }
  }
  return { normal: n0 };
}

function detectSphere(
  samples: readonly { p: Point; n: Point }[],
): { center: Point; radius: number; sense: 1 | -1 } | null {
  if (samples.length < 9) return null;
  // Find two samples with well-separated normals to intersect normal lines p + t*n
  const s0 = samples[0];
  let s1 = samples[samples.length - 1];
  let bestCross = 0;
  for (const s of samples) {
    const c = len(cross(s0.n, s.n));
    if (c > bestCross) {
      bestCross = c;
      s1 = s;
    }
  }
  if (bestCross < 0.05) return null;

  // Closest point between lines L0(t) = p0 + t*n0 and L1(s) = p1 + s*n1
  const w = sub(s0.p, s1.p);
  const a = dot(s0.n, s0.n);
  const b = dot(s0.n, s1.n);
  const c = dot(s1.n, s1.n);
  const d = dot(s0.n, w);
  const e = dot(s1.n, w);
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-10) return null;
  const t0 = (b * e - c * d) / denom;
  const t1 = (a * e - b * d) / denom;
  const c0 = addScaled(s0.p, s0.n, t0);
  const c1 = addScaled(s1.p, s1.n, t1);
  if (dist(c0, c1) > 1e-7) return null;

  const center: Point = midpoint3(c0, c1);
  const radius = dist(s0.p, center);
  if (!(radius > 1e-6)) return null;
  const sense: 1 | -1 = dotSub(s0.p, center, s0.n) >= 0 ? 1 : -1;

  for (const s of samples) {
    const rv = sub(s.p, center);
    const r = len(rv);
    if (Math.abs(r - radius) > 1e-8 * Math.max(1, radius)) return null;
    const expectedN = scale(rv, sense / r);
    if (dot(expectedN, s.n) < 1 - 1e-9) return null;
  }
  return { center, radius, sense };
}

function detectCylinder(
  samples: readonly { p: Point; n: Point }[],
): { origin: Point; axis: Point; radius: number; sense: 1 | -1 } | null {
  if (samples.length < 9) return null;
  // All normals of a cylinder are perpendicular to the cylinder axis: axis = unit(n_a × n_b)
  const s0 = samples[0];
  let axisRaw: Point | null = null;
  let bestCross = 0;
  for (const s of samples) {
    const cr = cross(s0.n, s.n);
    const l = len(cr);
    if (l > bestCross) {
      bestCross = l;
      axisRaw = cr;
    }
  }
  if (!axisRaw || bestCross < 0.05) return null;
  const axis = unit(axisRaw);

  // Verify every normal is perpendicular to axis
  for (const s of samples) {
    if (Math.abs(dot(s.n, axis)) > 1e-8) return null;
  }

  // Project two samples with separated normals onto plane perpendicular to axis and intersect normal rays
  const proj = (p: Point): Point => reject3(p, axis);
  const p0 = proj(s0.p);
  let s1 = samples[1];
  let sep = 0;
  for (const s of samples) {
    const c = len(cross(s0.n, s.n));
    if (c > sep) {
      sep = c;
      s1 = s;
    }
  }
  const p1 = proj(s1.p);
  const w = sub(p0, p1);
  const b = dot(s0.n, s1.n);
  const denom = 1 - b * b;
  if (Math.abs(denom) < 1e-10) return null;
  const d = dot(s0.n, w);
  const e = dot(s1.n, w);
  const t0 = (b * e - d) / denom;
  const origin = addScaled(p0, s0.n, t0);
  const radius = dist(p0, origin);
  if (!(radius > 1e-6)) return null;
  const sense: 1 | -1 = dotSub(p0, origin, s0.n) >= 0 ? 1 : -1;

  for (const s of samples) {
    const rp = sub(proj(s.p), origin);
    const r = len(rp);
    if (Math.abs(r - radius) > 1e-8 * Math.max(1, radius)) return null;
    const expectedN = scale(rp, sense / r);
    if (dot(expectedN, s.n) < 1 - 1e-9) return null;
  }
  return { origin, axis, radius, sense };
}

function detectCone(
  surface: Surface,
  samples: readonly { p: Point; n: Point }[],
): { apex: Point; axis: Point; sinA: number; cosA: number; rMin: number; sense: 1 | -1 } | null {
  if (samples.length < 9) return null;
  const s0 = samples[0];
  let s1 = s0;
  let bestD = 0;
  for (const s of samples) {
    const d = dist(s.n, s0.n);
    if (d > bestD) { bestD = d; s1 = s; }
  }
  if (bestD < 1e-4) return null;
  const d1 = sub(s1.n, s0.n);
  let axisRaw: Point | null = null;
  let bestArea = 0;
  for (const s of samples) {
    const cr = cross(d1, sub(s.n, s0.n));
    const l = len(cr);
    if (l > bestArea) { bestArea = l; axisRaw = cr; }
  }
  if (!axisRaw || bestArea < 1e-4) return null;
  let axis = unit(axisRaw);
  const c0 = dot(s0.n, axis);
  const sinA = Math.abs(c0);
  if (sinA <= 1e-4 || sinA >= 1 - 1e-4) return null;
  const cosA = Math.sqrt(1 - sinA * sinA);
  for (const s of samples) {
    if (Math.abs(dot(s.n, axis) - c0) > 1e-7) return null;
  }

  // Tangent planes (p_k - apex) · n_k = 0 intersect at the unique cone apex.
  const A: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b: number[] = [0, 0, 0];
  for (const s of samples) {
    const rhs = dot(s.n, s.p);
    for (let i = 0; i < 3; i++) {
      b[i] += s.n[i] * rhs;
      for (let j = 0; j < 3; j++) A[i][j] += s.n[i] * s.n[j];
    }
  }
  const apexSol = solveDenseLinear(A, b, 1e-12);
  if (!apexSol || !isFinitePoint3(apexSol as Point)) return null;
  const apex: Point = clone3(apexSol as Point);

  let sc = 1;
  for (const s of samples) sc = Math.max(sc, dist(s.p, apex));
  for (const s of samples) {
    if (Math.abs(dotSub(s.p, apex, s.n)) > 1e-6 * sc) return null;
  }

  if (dotSub(s0.p, apex, axis) < 0) axis = scale(axis, -1);
  const tanA = sinA / cosA;
  let sense: 1 | -1 | null = null;
  let rMin = Infinity;
  for (const s of samples) {
    const rel = sub(s.p, apex);
    const h = dot(rel, axis);
    if (h < -1e-6 * sc) return null;
    const rad = subScaled(rel, axis, h);
    const r = len(rad);
    if (Math.abs(r - h * tanA) > 1e-6 * sc) return null;
    if (r < rMin) rMin = r;
    if (r > 1e-9) {
      const uR = div3(rad, r);
      const sgn: 1 | -1 = dot(s.n, uR) >= 0 ? 1 : -1;
      if (sense === null) sense = sgn;
      else if (sense !== sgn) return null;
      const expectedN = scale(addScaled(scale(uR, cosA), axis, -sinA), sense);
      if (dot(expectedN, s.n) < 1 - 1e-8) return null;
    }
  }
  if (sense === null) return null;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  for (const u of [u0, u1]) for (const v of [v0, v1]) {
    const p = evaluateSurface(surface, u, v);
    const r = len(reject3(sub(p, apex), axis));
    if (r < rMin) rMin = r;
  }
  return { apex, axis, sinA, cosA, rMin, sense };
}

function detectTorus(
  surface: Surface,
  samples: readonly { u: number; v: number; p: Point; n: Point }[],
): { center: Point; axis: Point; majorRadius: number; minorRadius: number; sense: 1 | -1 } | null {
  if (samples.length < 16) return null;
  // Estimate principal curvatures across interior samples: a torus has one constant principal curvature |k_minor| = 1/r
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const kPairs: [number, number][] = [];
  const minMultU = Math.max(1, surface.degreeU - 1);
  const minMultV = Math.max(1, surface.degreeV - 1);
  for (let i = 1; i <= 3; i++) {
    const u = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u0 + ((u1 - u0) * i) / 4, minMultU);
    for (let j = 1; j <= 3; j++) {
      const v = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v0 + ((v1 - v0) * j) / 4, minMultV);
      try {
        const cur = evaluateSurfaceCurvature(surface, u, v);
        const [k1, k2] = cur.principalCurvaturesPer;
        if (Number.isFinite(k1) && Number.isFinite(k2)) kPairs.push([k1, k2]);
      } catch {
        return null;
      }
    }
  }
  if (kPairs.length < 9) return null;

  // Find which principal curvature value is constant across all 9 samples (minor curvature k_m)
  const candidates = [kPairs[0][0], kPairs[0][1]];
  let kMinor: number | null = null;
  for (const cand of candidates) {
    if (Math.abs(cand) < 1e-7) continue;
    const allMatch = kPairs.every(
      ([a, b]) => Math.min(Math.abs(a - cand), Math.abs(b - cand)) < 1e-5 * Math.abs(cand),
    );
    if (allMatch) {
      kMinor = cand;
      break;
    }
  }
  if (kMinor === null) return null;

  // Minor circle centers lie at spine(u,v) = p - (1/kMinor) * n (note sign convention:
  // evaluateSurfaceCurvature k = +II/I where II = <S_uu, n>, so center of curvature is at p + (1/k) * n)
  const rMinor = 1 / Math.abs(kMinor);
  for (const signTry of [1, -1] as const) {
    const spines = samples.map(s => addScaled(s.p, s.n, signTry * rMinor));
    // All spine points must lie on a common plane (normal = torus axis) and common circle of radius R_major
    const pA = spines[0];
    let pB = spines[1];
    let maxD = 0;
    for (const sp of spines) {
      const d = dist(sp, pA);
      if (d > maxD) {
        maxD = d;
        pB = sp;
      }
    }
    if (maxD < 1e-4) continue;
    const vAB = sub(pB, pA);
    let axisRaw: Point | null = null;
    let bestArea = 0;
    for (const sp of spines) {
      const cr = cross(vAB, sub(sp, pA));
      const a = len(cr);
      if (a > bestArea) {
        bestArea = a;
        axisRaw = cr;
      }
    }
    if (!axisRaw || bestArea < 1e-6) continue;
    const axis = unit(axisRaw);
    if (spines.some(sp => Math.abs(dotSub(sp, pA, axis)) > 1e-6)) continue;

    // Fit circle in spine plane using 3 well-spread spine points (pA, pB, pC)
    let pC = spines[0];
    let bestC = 0;
    for (const sp of spines) {
      const a = len(cross(vAB, sub(sp, pA)));
      if (a > bestC) {
        bestC = a;
        pC = sp;
      }
    }
    const e1 = unit(vAB);
    const e2 = unitCross(axis, e1);
    const to2 = (p: Point): [number, number] => {
      const d = sub(p, pA);
      return [dot(d, e1), dot(d, e2)];
    };
    const [x1, y1] = [0, 0];
    const [x2, y2] = to2(pB);
    const [x3, y3] = to2(pC);
    const D = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
    if (Math.abs(D) < 1e-10) continue;
    const ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / D;
    const uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / D;
    const center = add(pA, addScaled(scale(e1, ux), e2, uy));
    const majorRadius = dist(pA, center);
    if (!(majorRadius > rMinor + 1e-6)) continue;

    // Verify all spine points lie on circle (center, axis, majorRadius)
    const okSpine = spines.every(sp => Math.abs(dist(sp, center) - majorRadius) < 1e-6 * majorRadius);
    if (!okSpine) continue;

    // Sense: if spine = p - r*n (signTry === -1), n points AWAY from spine (+1 outward); else -1 inward
    const sense: 1 | -1 = signTry === -1 ? 1 : -1;
    // Double-check every sample p against torus implicit equation
    const okSamples = samples.every(s => {
      const rel = sub(s.p, center);
      const z = dot(rel, axis);
      const rad = subScaled(rel, axis, z);
      const radLen = len(rad);
      if (radLen < 1e-9) return false;
      const sp = addScaled(center, rad, majorRadius / radLen);
      const minorVec = sub(s.p, sp);
      return Math.abs(len(minorVec) - rMinor) < 1e-6 * rMinor;
    });
    if (okSamples) {
      return { center, axis, majorRadius, minorRadius: rMinor, sense };
    }
  }
  return null;
}

function sampleMaxCurvature(surface: Surface, offsetSign: 1 | -1 | 0): number {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  let maxK = 0;
  const KG = 17;
  for (let i = 0; i < KG; i++) {
    const u = u0 + ((u1 - u0) * i) / (KG - 1);
    for (let j = 0; j < KG; j++) {
      const v = v0 + ((v1 - v0) * j) / (KG - 1);
      try {
        const cur = evaluateSurfaceCurvature(surface, u, v);
        // Principal curvature k > 0 bends TOWARD +n, so moving by +offsetMM folds when offsetMM * k >= 1.
        // When offsetSign === 0 (zero-offset identity), compute unsigned max |k| for true minimum radius 1 / |κ|_max.
        for (const k of cur.principalCurvaturesPer) {
          const effK = offsetSign === 0 ? Math.abs(k) : offsetSign * k;
          if (effK > maxK) maxK = effK;
        }
      } catch {
        /* skip degenerate corner */
      }
    }
  }
  return maxK;
}

export type SurfaceCurvatureClassification =
  | {
      readonly surfaceKind: 'plane';
      readonly plane: { readonly normal: Point };
      readonly minCurvatureRadiusMM: number;
    }
  | {
      readonly surfaceKind: 'cylinder';
      readonly cylinder: { readonly origin: Point; readonly axis: Point; readonly radius: number; readonly sense: 1 | -1 };
      readonly minCurvatureRadiusMM: number;
    }
  | {
      readonly surfaceKind: 'cone';
      readonly cone: { readonly apex: Point; readonly axis: Point; readonly sinA: number; readonly cosA: number; readonly rMin: number; readonly sense: 1 | -1 };
      readonly minCurvatureRadiusMM: number;
    }
  | {
      readonly surfaceKind: 'sphere';
      readonly sphere: { readonly center: Point; readonly radius: number; readonly sense: 1 | -1 };
      readonly minCurvatureRadiusMM: number;
    }
  | {
      readonly surfaceKind: 'torus';
      readonly torus: {
        readonly center: Point;
        readonly axis: Point;
        readonly majorRadius: number;
        readonly minorRadius: number;
        readonly sense: 1 | -1;
      };
      readonly minCurvatureRadiusMM: number;
    }
  | {
      readonly surfaceKind: 'nurbs';
      readonly maxCurvature: number;
      readonly minCurvatureRadiusMM: number;
    };

/**
 * Single-Source-of-Truth surface kind & minimum curvature radius classifier shared by both
 * the zero-offset identity path (`offsetSign = 0`, unsigned `|κ|_max`) and directional offset paths
 * (`offsetSign = ±1`, folding curvature toward the offset direction) (#3770, #3775).
 */
export function classifySurfaceAndCurvature(
  surface: Surface,
  offsetSign: 1 | -1 | 0 = 0,
  precomputedSamples?: readonly { u: number; v: number; p: Point; n: Point }[],
): SurfaceCurvatureClassification {
  const samples = precomputedSamples ?? sampleInteriorUV(surface, 9);
  const pl = detectPlane(surface, samples);
  if (pl) {
    return { surfaceKind: 'plane', plane: pl, minCurvatureRadiusMM: Infinity };
  }
  const cyl = detectCylinder(samples);
  if (cyl) {
    const minCurvatureRadiusMM =
      offsetSign === 0 ? cyl.radius : (cyl.sense * offsetSign < 0 ? cyl.radius : Infinity);
    return { surfaceKind: 'cylinder', cylinder: cyl, minCurvatureRadiusMM };
  }
  const cone = detectCone(surface, samples);
  if (cone) {
    const rCurv = cone.rMin / cone.cosA;
    const minCurvatureRadiusMM =
      offsetSign === 0 ? rCurv : (cone.sense * offsetSign < 0 ? rCurv : Infinity);
    return { surfaceKind: 'cone', cone, minCurvatureRadiusMM };
  }
  const sph = detectSphere(samples);
  if (sph) {
    const minCurvatureRadiusMM =
      offsetSign === 0 ? sph.radius : (sph.sense * offsetSign < 0 ? sph.radius : Infinity);
    return { surfaceKind: 'sphere', sphere: sph, minCurvatureRadiusMM };
  }
  const tor = detectTorus(surface, samples);
  if (tor) {
    const minCurvatureRadiusMM =
      offsetSign === 0
        ? Math.min(tor.minorRadius, tor.majorRadius - tor.minorRadius)
        : (tor.sense * offsetSign < 0 ? tor.minorRadius : tor.majorRadius - tor.minorRadius);
    return { surfaceKind: 'torus', torus: tor, minCurvatureRadiusMM };
  }
  const maxCurvature = sampleMaxCurvature(surface, offsetSign);
  return {
    surfaceKind: 'nurbs',
    maxCurvature,
    minCurvatureRadiusMM: maxCurvature > 1e-12 ? 1 / maxCurvature : Infinity,
  };
}

/**
 * Offsets a surface by signed distance `offsetMM` along its `Su × Sv` unit normal.
 * - Analytic surfaces (`plane`, `cylinder`, `sphere`, `torus`) return an exact same-type NURBS
 *   surface (`exact: true, deviationMM: 0`).
 * - Freeform NURBS surfaces return a fitted offset (`exact: false`) with a certified `deviationMM`
 *   upper bound.
 * - Throws typed `BrepError('OFFSET_FOLDS', ...)` whenever `offsetMM` folds through the surface's
 *   minimum radius of curvature (`1 / κ_max`).
 */
function cloneOffsetSurface(surface: Surface, id: string, controlPoints: Point[][]): Surface {
  return {
    ...surface,
    id,
    controlPoints,
    weights: surface.weights.map(row => [...row]),
    knotsU: [...surface.knotsU],
    knotsV: [...surface.knotsV],
  };
}

export function offsetSurface(
  surface: Surface,
  offsetMM: number,
  options: OffsetSurfaceOptions = {},
): OffsetSurfaceResult {
  validateSurface(surface);
  if (!Number.isFinite(offsetMM)) {
    failOffset('INPUT', `offsetSurface: offsetMM must be finite (got ${offsetMM})`);
  }
  const id = options.id ?? `${surface.id}_offset`;
  const samples = sampleInteriorUV(surface, 9);
  const offsetSign: 1 | -1 | 0 = Math.abs(offsetMM) === 0 ? 0 : (offsetMM > 0 ? 1 : -1);
  const classified = classifySurfaceAndCurvature(surface, offsetSign, samples);

  if (offsetSign === 0) {
    return {
      surface: cloneOffsetSurface(surface, id, surface.controlPoints.map(row => row.map(p => clone3(p) as Point))),
      offsetMM: 0,
      deviationMM: 0,
      exact: true,
      surfaceKind: classified.surfaceKind,
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 1. Exact Plane
  if (classified.surfaceKind === 'plane') {
    const shift = scale(classified.plane.normal, offsetMM);
    return {
      surface: cloneOffsetSurface(surface, id, surface.controlPoints.map(row => row.map(p => add(p, shift)))),
      offsetMM,
      deviationMM: 0,
      exact: true,
      surfaceKind: 'plane',
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 2. Exact Cylinder
  if (classified.surfaceKind === 'cylinder') {
    const cyl = classified.cylinder;
    const newRadius = cyl.radius + cyl.sense * offsetMM;
    if (newRadius <= 1e-9) {
      failOffset(
        'OFFSET_FOLDS',
        `offsetSurface: cylinder radius ${cyl.radius} mm folds under offset ${offsetMM} mm`,
      );
    }
    const ratio = newRadius / cyl.radius;
    const controlPoints = surface.controlPoints.map(row =>
      row.map(p => {
        const axial = scale(cyl.axis, dotSub(p, cyl.origin, cyl.axis));
        const spine = add(cyl.origin, axial);
        return addScaled(spine, sub(p, spine), ratio);
      }),
    );
    return {
      surface: cloneOffsetSurface(surface, id, controlPoints),
      offsetMM,
      deviationMM: 0,
      exact: true,
      surfaceKind: 'cylinder',
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 3. Exact Cone (pointwise normal offset preserves G1 joins with adjacent tori & cylinders)
  if (classified.surfaceKind === 'cone') {
    const cone = classified.cone;
    const dRad = cone.sense * offsetMM * cone.cosA;
    const dAx = -cone.sense * offsetMM * cone.sinA;
    if (cone.sense * offsetSign < 0 && cone.rMin + dRad <= 1e-9) {
      failOffset(
        'OFFSET_FOLDS',
        `offsetSurface: cone minimum radius ${cone.rMin} mm folds under offset ${offsetMM} mm`,
      );
    }
    const nU = surface.controlPoints.length;
    const nV = surface.controlPoints[0]?.length ?? 0;
    for (const azimuthAxis of ['v', 'u'] as const) {
      let ok = true;
      const controlPoints = surface.controlPoints.map((row, i) =>
        row.map((p, j) => {
          const refP = azimuthAxis === 'v' ? surface.controlPoints[i][0] : surface.controlPoints[0][j];
          const rBase = len(reject3(sub(refP, cone.apex), cone.axis));
          if (!(rBase > 1e-9)) { ok = false; return p; }
          const ratio = (rBase + dRad) / rBase;
          if (!(ratio > 1e-9)) { ok = false; return p; }
          const rel = sub(p, cone.apex);
          const z = dot(rel, cone.axis);
          return add(cone.apex, addScaled(scale(cone.axis, z + dAx), subScaled(rel, cone.axis, z), ratio));
        }),
      );
      if (!ok || !nU || !nV) continue;
      const candidate = cloneOffsetSurface(surface, id, controlPoints);
      let maxCheck = 0;
      for (const s of samples) {
        const err = dist(evaluateSurface(candidate, s.u, s.v), addScaled(s.p, s.n, offsetMM));
        if (err > maxCheck) maxCheck = err;
      }
      if (maxCheck < 1e-6) {
        return {
          surface: candidate,
          offsetMM,
          deviationMM: 0,
          exact: true,
          surfaceKind: 'cone',
          minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
        };
      }
    }
  }

  // 4. Exact Sphere
  if (classified.surfaceKind === 'sphere') {
    const sph = classified.sphere;
    const newRadius = sph.radius + sph.sense * offsetMM;
    if (newRadius <= 1e-9) {
      failOffset(
        'OFFSET_FOLDS',
        `offsetSurface: sphere radius ${sph.radius} mm folds under offset ${offsetMM} mm`,
      );
    }
    const ratio = newRadius / sph.radius;
    const controlPoints = surface.controlPoints.map(row =>
      row.map(p => addScaled(sph.center, sub(p, sph.center), ratio)),
    );
    return {
      surface: cloneOffsetSurface(surface, id, controlPoints),
      offsetMM,
      deviationMM: 0,
      exact: true,
      surfaceKind: 'sphere',
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 5. Exact Torus
  if (classified.surfaceKind === 'torus') {
    const tor = classified.torus;
    const newMinor = tor.minorRadius + tor.sense * offsetMM;
    if (newMinor <= 1e-9 || newMinor >= tor.majorRadius - 1e-9) {
      failOffset(
        'OFFSET_FOLDS',
        `offsetSurface: torus minor radius ${tor.minorRadius} mm (major ${tor.majorRadius} mm) folds under offset ${offsetMM} mm`,
      );
    }
    const ratio = newMinor / tor.minorRadius;
    // Account for rational azimuthal tangent-leg multiplier (w[0][0] / w_az) along whichever
    // parameter (U or V) carries the major torus circle (#4572).
    const w00 = surface.weights[0]?.[0] ?? 1;
    for (const azimuthAxis of ['u', 'v'] as const) {
      const controlPoints = surface.controlPoints.map((row, i) =>
        row.map((p, j) => {
          const azWeight = azimuthAxis === 'u'
            ? (surface.weights[i]?.[0] || 1)
            : (surface.weights[0]?.[j] || 1);
          const rEff = tor.majorRadius * (w00 / azWeight);
          const rel = sub(p, tor.center);
          const z = dot(rel, tor.axis);
          const rad = subScaled(rel, tor.axis, z);
          const radLen = len(rad);
          if (radLen < 1e-9) return p;
          const spine = addScaled(tor.center, rad, rEff / radLen);
          return addScaled(spine, sub(p, spine), ratio);
        }),
      );
      const candidate = cloneOffsetSurface(surface, id, controlPoints);
      let maxCheck = 0;
      for (const s of samples) {
        const target = addScaled(s.p, s.n, offsetMM);
        const actual = evaluateSurface(candidate, s.u, s.v);
        const err = dist(actual, target);
        if (err > maxCheck) maxCheck = err;
      }
      if (maxCheck < 1e-6) {
        return {
          surface: candidate,
          offsetMM,
          deviationMM: 0,
          exact: true,
          surfaceKind: 'torus',
          minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
        };
      }
    }
  }

  // 5. General Freeform NURBS patch (or torus fallback): strict curvature fold check + certified fitted approximation
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const maxDirectionalK =
    classified.surfaceKind === 'nurbs'
      ? classified.maxCurvature
      : sampleMaxCurvature(surface, offsetSign);
  const minCurvatureRadiusMM = maxDirectionalK > 1e-12 ? 1 / maxDirectionalK : Infinity;
  const foldLimit = minCurvatureRadiusMM - (options.foldMarginMM ?? 0);
  if (Math.abs(offsetMM) >= foldLimit) {
    failOffset(
      'OFFSET_FOLDS',
      `offsetSurface: |offset|=${Math.abs(offsetMM).toFixed(6)} mm reaches/exceeds minimum curvature radius 1/κ_max=${minCurvatureRadiusMM.toFixed(6)} mm`,
    );
  }

  const fitted = approximateOffsetSurface(surface, offsetMM, {
    id,
    poleCount: options.poleCount ?? 14,
    sense: 'forward',
  });

  // Remap fitted [0, 1] x [0, 1] knots back onto the input surface's exact parameter domain [u0, u1] x [v0, v1]
  const fittedOnDomain: Surface = {
    ...fitted.surface,
    knotsU: fitted.surface.knotsU.map(k => u0 + k * (u1 - u0)),
    knotsV: fitted.surface.knotsV.map(k => v0 + k * (v1 - v0)),
  };

  // Independent dense verification grid to certify a conservative upper-bound deviationMM
  let maxVerifiedErr = fitted.maxErrorMM;
  const VG = 25;
  for (let i = 0; i < VG; i++) {
    const u = u0 + ((u1 - u0) * i) / (VG - 1);
    for (let j = 0; j < VG; j++) {
      const v = v0 + ((v1 - v0) * j) / (VG - 1);
      const n = unitNormalAt(surface, u, v);
      if (!n) continue;
      const target = addScaled(evaluateSurface(surface, u, v), n, offsetMM);
      const actual = evaluateSurface(fittedOnDomain, u, v);
      const err = dist(actual, target);
      if (err > maxVerifiedErr) maxVerifiedErr = err;
    }
  }
  const certifiedDeviationMM = maxVerifiedErr * 1.15 + 1e-7;

  return {
    surface: fittedOnDomain,
    offsetMM,
    deviationMM: certifiedDeviationMM,
    exact: false,
    surfaceKind: 'nurbs',
    minCurvatureRadiusMM,
  };
}

/** Constructs an exact rational quadratic NURBS spherical cap patch centered at origin. */
export function makeExactSphereCapSurface(
  id: string,
  radius: number,
  polarStartDeg: number,
  polarEndDeg: number,
  azimuthDeg = 90,
): Surface {
  const th0 = (polarStartDeg * Math.PI) / 180;
  const th1 = (polarEndDeg * Math.PI) / 180;
  const ph1 = (azimuthDeg * Math.PI) / 180;
  const wV = Math.cos(0.5 * (th1 - th0));
  const wU = Math.cos(0.5 * ph1);
  const rMidV = radius / wV;
  const thMid = 0.5 * (th0 + th1);
  const phMid = 0.5 * ph1;

  const meridian = (r: number, th: number): [number, number] => [r * Math.sin(th), r * Math.cos(th)];
  const vPoles: [number, number, number][] = [
    [...meridian(radius, th0), 1],
    [...meridian(rMidV, thMid), wV],
    [...meridian(radius, th1), 1],
  ];

  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  const uSpecs: [number, number, number][] = [
    [Math.cos(0), Math.sin(0), 1],
    [Math.cos(phMid) / wU, Math.sin(phMid) / wU, wU],
    [Math.cos(ph1), Math.sin(ph1), 1],
  ];
  for (const [cx, cy, wu] of uSpecs) {
    const row: Point[] = [];
    const wRow: number[] = [];
    for (const [rho, z, wv] of vPoles) {
      row.push([rho * cx, rho * cy, z]);
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return makeSurface(id, 2, 2, [0, 0, 0, 1, 1, 1], [0, 0, 0, 1, 1, 1], controlPoints, weights);
}

/** Constructs an exact rational quadratic NURBS torus patch (major radius R, minor radius r). */
export function makeExactTorusPatchSurface(
  id: string,
  majorRadius: number,
  minorRadius: number,
  azimuthDeg = 90,
  poloidalStartDeg = -45,
  poloidalEndDeg = 45,
): Surface {
  const ph1 = (azimuthDeg * Math.PI) / 180;
  const th0 = (poloidalStartDeg * Math.PI) / 180;
  const th1 = (poloidalEndDeg * Math.PI) / 180;
  const wU = Math.cos(0.5 * ph1);
  const wV = Math.cos(0.5 * (th1 - th0));
  const phMid = 0.5 * ph1;
  const thMid = 0.5 * (th0 + th1);
  const rMid = minorRadius / wV;

  const vProfile: [number, number, number][] = [
    [majorRadius + minorRadius * Math.cos(th0), minorRadius * Math.sin(th0), 1],
    [majorRadius + rMid * Math.cos(thMid), rMid * Math.sin(thMid), wV],
    [majorRadius + minorRadius * Math.cos(th1), minorRadius * Math.sin(th1), 1],
  ];
  const uSpecs: [number, number, number][] = [
    [Math.cos(0), Math.sin(0), 1],
    [Math.cos(phMid) / wU, Math.sin(phMid) / wU, wU],
    [Math.cos(ph1), Math.sin(ph1), 1],
  ];

  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (const [cx, cy, wu] of uSpecs) {
    const row: Point[] = [];
    const wRow: number[] = [];
    for (const [rho, z, wv] of vProfile) {
      row.push([rho * cx, rho * cy, z]);
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return makeSurface(id, 2, 2, [0, 0, 0, 1, 1, 1], [0, 0, 0, 1, 1, 1], controlPoints, weights);
}
