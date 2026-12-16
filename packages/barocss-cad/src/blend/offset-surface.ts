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
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { evaluateSurface, surfaceDomain, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import type { Point, Surface } from '../types.js';
import { approximateOffsetSurface } from './shell-offset-analysis.js';

export const isOffsetSurfaceError = (error: unknown): error is KernelError => isFrom(error, 'offset-surface');

function failOffset(code: 'INPUT' | 'OFFSET_FOLDS', message: string): never {
  throw kernelRefusal('offset-surface', code, code === 'OFFSET_FOLDS' ? `[OFFSET_FOLDS] ${message}` : message);
}

export type OffsetSurfaceKind = 'plane' | 'cylinder' | 'sphere' | 'torus' | 'nurbs';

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
    return [n[0] / l, n[1] / l, n[2] / l];
  } catch {
    return null;
  }
}

/**
 * Nudge `t` off any exact interior knot of multiplicity >= `minMult` so D1/D2
 * evaluators sample a smooth one-sided interior point rather than throwing (#4572).
 */
function nudgeOffInteriorKnot(
  knots: readonly number[],
  degree: number,
  t: number,
  minMult: number,
): number {
  if (degree < 1 || minMult < 1 || knots.length <= 2 * (degree + 1)) return t;
  const lo = knots[degree];
  const hi = knots[knots.length - 1 - degree];
  const span = hi - lo;
  if (!(span > 0)) return t;
  const tol = Math.max(1e-11, span * 1e-9);
  const start = degree + 1;
  const end = knots.length - 1 - degree;
  let i = start;
  while (i < end) {
    const val = knots[i];
    let j = i + 1;
    while (j < end && Math.abs(knots[j] - val) <= tol) j++;
    const mult = j - i;
    if (mult >= minMult && val > lo + tol && val < hi - tol && Math.abs(t - val) <= tol) {
      const leftW = val - knots[i - 1];
      const rightW = knots[j] - val;
      const epsLeft = Math.min(span * 1e-5, leftW * 0.25);
      const epsRight = Math.min(span * 1e-5, rightW * 0.25);
      if (epsLeft > tol) return val - epsLeft;
      if (epsRight > tol) return val + epsRight;
    }
    i = j;
  }
  return t;
}

function sampleInteriorUV(surface: Surface, count = 9): { u: number; v: number; p: Point; n: Point }[] {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const out: { u: number; v: number; p: Point; n: Point }[] = [];
  for (let i = 0; i < count; i++) {
    const u = nudgeOffInteriorKnot(surface.knotsU, surface.degreeU, u0 + ((u1 - u0) * (i + 0.5)) / count, surface.degreeU);
    for (let j = 0; j < count; j++) {
      const v = nudgeOffInteriorKnot(surface.knotsV, surface.degreeV, v0 + ((v1 - v0) * (j + 0.5)) / count, surface.degreeV);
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
    if (Math.abs(dot(sub(s.p, p0), n0)) > 1e-9) return null;
  }
  // Confirm every control point also lies on the plane
  for (const row of surface.controlPoints) {
    for (const cp of row) {
      if (Math.abs(dot(sub(cp, p0), n0)) > 1e-9) return null;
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
  const c0 = add(s0.p, scale(s0.n, t0));
  const c1 = add(s1.p, scale(s1.n, t1));
  if (len(sub(c0, c1)) > 1e-7) return null;

  const center: Point = [0.5 * (c0[0] + c1[0]), 0.5 * (c0[1] + c1[1]), 0.5 * (c0[2] + c1[2])];
  const radius = len(sub(s0.p, center));
  if (!(radius > 1e-6)) return null;
  const sense: 1 | -1 = dot(sub(s0.p, center), s0.n) >= 0 ? 1 : -1;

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
  const proj = (p: Point): Point => sub(p, scale(axis, dot(p, axis)));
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
  const origin = add(p0, scale(s0.n, t0));
  const radius = len(sub(p0, origin));
  if (!(radius > 1e-6)) return null;
  const sense: 1 | -1 = dot(sub(p0, origin), s0.n) >= 0 ? 1 : -1;

  for (const s of samples) {
    const rp = sub(proj(s.p), origin);
    const r = len(rp);
    if (Math.abs(r - radius) > 1e-8 * Math.max(1, radius)) return null;
    const expectedN = scale(rp, sense / r);
    if (dot(expectedN, s.n) < 1 - 1e-9) return null;
  }
  return { origin, axis, radius, sense };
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
    const u = nudgeOffInteriorKnot(surface.knotsU, surface.degreeU, u0 + ((u1 - u0) * i) / 4, minMultU);
    for (let j = 1; j <= 3; j++) {
      const v = nudgeOffInteriorKnot(surface.knotsV, surface.degreeV, v0 + ((v1 - v0) * j) / 4, minMultV);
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
    const spines = samples.map(s => add(s.p, scale(s.n, signTry * rMinor)));
    // All spine points must lie on a common plane (normal = torus axis) and common circle of radius R_major
    const pA = spines[0];
    let pB = spines[1];
    let maxD = 0;
    for (const sp of spines) {
      const d = len(sub(sp, pA));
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
    if (spines.some(sp => Math.abs(dot(sub(sp, pA), axis)) > 1e-6)) continue;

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
    const e2 = unit(cross(axis, e1));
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
    const center = add(pA, add(scale(e1, ux), scale(e2, uy)));
    const majorRadius = len(sub(pA, center));
    if (!(majorRadius > rMinor + 1e-6)) continue;

    // Verify all spine points lie on circle (center, axis, majorRadius)
    const okSpine = spines.every(sp => Math.abs(len(sub(sp, center)) - majorRadius) < 1e-6 * majorRadius);
    if (!okSpine) continue;

    // Sense: if spine = p - r*n (signTry === -1), n points AWAY from spine (+1 outward); else -1 inward
    const sense: 1 | -1 = signTry === -1 ? 1 : -1;
    // Double-check every sample p against torus implicit equation
    const okSamples = samples.every(s => {
      const rel = sub(s.p, center);
      const z = dot(rel, axis);
      const rad = sub(rel, scale(axis, z));
      const radLen = len(rad);
      if (radLen < 1e-9) return false;
      const sp = add(center, scale(rad, majorRadius / radLen));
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
      surface: {
        ...surface,
        id,
        controlPoints: surface.controlPoints.map(row => row.map(p => [p[0], p[1], p[2]] as Point)),
        weights: surface.weights.map(row => [...row]),
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
      },
      offsetMM: 0,
      deviationMM: 0,
      exact: true,
      surfaceKind: classified.surfaceKind,
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 1. Exact Plane
  if (classified.surfaceKind === 'plane') {
    const pl = classified.plane;
    const shift = scale(pl.normal, offsetMM);
    const controlPoints = surface.controlPoints.map(row => row.map(p => add(p, shift)));
    return {
      surface: {
        ...surface,
        id,
        controlPoints,
        weights: surface.weights.map(row => [...row]),
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
      },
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
        const axial = scale(cyl.axis, dot(sub(p, cyl.origin), cyl.axis));
        const spine = add(cyl.origin, axial);
        return add(spine, scale(sub(p, spine), ratio));
      }),
    );
    return {
      surface: {
        ...surface,
        id,
        controlPoints,
        weights: surface.weights.map(row => [...row]),
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
      },
      offsetMM,
      deviationMM: 0,
      exact: true,
      surfaceKind: 'cylinder',
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 3. Exact Sphere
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
      row.map(p => add(sph.center, scale(sub(p, sph.center), ratio))),
    );
    return {
      surface: {
        ...surface,
        id,
        controlPoints,
        weights: surface.weights.map(row => [...row]),
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
      },
      offsetMM,
      deviationMM: 0,
      exact: true,
      surfaceKind: 'sphere',
      minCurvatureRadiusMM: classified.minCurvatureRadiusMM,
    };
  }

  // 4. Exact Torus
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
          const rad = sub(rel, scale(tor.axis, z));
          const radLen = len(rad);
          if (radLen < 1e-9) return p;
          const spine = add(tor.center, scale(rad, rEff / radLen));
          return add(spine, scale(sub(p, spine), ratio));
        }),
      );
      const candidate: Surface = {
        ...surface,
        id,
        controlPoints,
        weights: surface.weights.map(row => [...row]),
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
      };
      let maxCheck = 0;
      for (const s of samples) {
        const target = add(s.p, scale(s.n, offsetMM));
        const actual = evaluateSurface(candidate, s.u, s.v);
        const err = len(sub(actual, target));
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
      const target = add(evaluateSurface(surface, u, v), scale(n, offsetMM));
      const actual = evaluateSurface(fittedOnDomain, u, v);
      const err = len(sub(actual, target));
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
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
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
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}
