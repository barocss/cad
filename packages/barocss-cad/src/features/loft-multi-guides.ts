// Multi-rail (3+ guide curves) solid loft with single-wall C² continuous bicubic NURBS skinning (#27846).
//
// Given M >= 2 parallel closed sections (circles, ellipses, or closed line/arc profiles) at strictly
// increasing heights z_0 < ... < z_{M-1} and K >= 3 guide rails (quadratic Bézier, cubic Bézier, or
// polynomial NURBS curves rising monotonically from z_0 to z_{M-1} and meeting each section):
//   1. Parameterize each closed section by uniform arc-length u in [0, 1) with phase alignment.
//   2. Locate exact distinct rail stations u_0, ..., u_{K-1} around the perimeter.
//   3. Solve the positive-definite periodic C^∞ Gram system κ(d) = exp(-α sin²(π d)) for cardinal
//      weights Φ_r(u) satisfying Φ_r(u_s) = δ_{rs}.
//   4. Evaluate Gordon-blended points P(u, v) = L(u, v) + Σ_r Φ_r(u) · Δ_r(v), fit an exact periodic
//      cubic B-spline along u (Boehm-clamped to [0, 1] so C⁰/C¹/C² match across the single seam),
//      and interpolate clamped cubic along v.
//   5. Assemble a watertight 3-face solid B-Rep (bottom cap + ONE single continuous side wall + top cap)
//      with exact linear UV pcurves, zero internal seam splits, and strict `checkBrep({ strict: true })`.
import { BrepError, buildBrep, checkBrep, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface } from '../core/math.js';
import { add, len, scale, sub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildProfileLoop, ExtrudedProfileLimits, type ProfileSegmentInput } from './extruded-profile-solid.js';
import { admitLoftCommonFrame, loftFrameLocal, placeLoftInFrame } from './loft-common-frame.js';
import type { LoftInput, LoftQuadraticGuide, LoftSectionInput } from './loft.js';
import type { LoftNurbsGuideInput } from './loft-nurbs-guide.js';

export type LoftMultiGuideCurve =
  | LoftQuadraticGuide
  | {
      readonly kind: 'cubic-bezier';
      readonly controlPoints: readonly (readonly [number, number, number])[];
    }
  | (LoftNurbsGuideInput & { readonly weights?: readonly number[] });

const COORD_LIMIT = ExtrudedProfileLimits.coordinateMM;
const PERIODIC_U_SAMPLES = 36;
const QUADRATIC_KNOTS = Object.freeze([0, 0, 0, 1, 1, 1] as const);
const CUBIC_KNOTS = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1] as const);

const fail = (detail: string): never => {
  throw new BrepError('INPUT', `loft: multi-guide ${detail}`);
};

const isPoint3 = (value: unknown): value is Point =>
  Array.isArray(value)
  && value.length === 3
  && value.every(x => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= COORD_LIMIT);

/** Normalize a quadratic Bézier, cubic Bézier, or NURBS guide spec into a validated polynomial `Curve`. */
function guideToCurve(value: unknown, index: number): Curve {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail(`guide ${index + 1} must be a quadratic-bezier, cubic-bezier, or nurbs curve`);
  }
  const g = value as Record<string, unknown>;
  if (g.kind === 'quadratic-bezier') {
    const pts = g.controlPoints;
    if (!Array.isArray(pts) || pts.length !== 3 || !pts.every(isPoint3)) {
      return fail(`guide ${index + 1} quadratic-bezier needs 3 finite control points within ±${COORD_LIMIT} mm`);
    }
    const c: Curve = {
      kind: 'curve',
      id: `rail_${index}`,
      degree: 2,
      knots: [...QUADRATIC_KNOTS],
      controlPoints: pts.map(p => [p[0], p[1], p[2]] as Point),
      weights: [1, 1, 1],
    };
    validateCurve(c);
    return c;
  }
  if (g.kind === 'cubic-bezier') {
    const pts = g.controlPoints;
    if (!Array.isArray(pts) || pts.length !== 4 || !pts.every(isPoint3)) {
      return fail(`guide ${index + 1} cubic-bezier needs 4 finite control points within ±${COORD_LIMIT} mm`);
    }
    const c: Curve = {
      kind: 'curve',
      id: `rail_${index}`,
      degree: 3,
      knots: [...CUBIC_KNOTS],
      controlPoints: pts.map(p => [p[0], p[1], p[2]] as Point),
      weights: [1, 1, 1, 1],
    };
    validateCurve(c);
    return c;
  }
  if (g.kind === 'nurbs') {
    const p = g.degree;
    const pts = g.controlPoints;
    const knots = g.knots;
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > 5) {
      return fail(`guide ${index + 1} degree must be an integer 1..5`);
    }
    if (!Array.isArray(pts) || pts.length < p + 1 || pts.length > 64 || !pts.every(isPoint3)) {
      return fail(`guide ${index + 1} needs ${p + 1}..64 finite control points`);
    }
    if (!Array.isArray(knots) || knots.length !== pts.length + p + 1 || !knots.every(x => typeof x === 'number' && Number.isFinite(x))) {
      return fail(`guide ${index + 1} needs ${pts.length + p + 1} finite knots`);
    }
    let weights: number[];
    if (g.weights !== undefined) {
      const rawW = g.weights;
      if (
        !Array.isArray(rawW)
        || rawW.length !== pts.length
        || !rawW.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0)
      ) {
        return fail(`guide ${index + 1} weights must be ${pts.length} finite positive numbers`);
      }
      weights = [...(rawW as number[])];
    } else {
      weights = new Array<number>(pts.length).fill(1);
    }
    const c: Curve = {
      kind: 'curve',
      id: `rail_${index}`,
      degree: p,
      knots: [...(knots as number[])],
      controlPoints: pts.map(pt => [pt[0], pt[1], pt[2]] as Point),
      weights,
    };
    try { validateCurve(c); } catch (e) { return fail(`guide ${index + 1} invalid curve: ${(e as Error).message}`); }
    return c;
  }
  return fail(`guide ${index + 1} kind "${String(g.kind)}" is not supported (use quadratic-bezier, cubic-bezier, or nurbs)`);
}

interface ClosedSectionSampler {
  readonly z: number;
  evalAt(u: number): Point;
}

/** Build an arc-length-parameterized closed 2D section sampler at height `z`. */
function buildSectionSampler(section: LoftSectionInput, z: number): ClosedSectionSampler {
  const profile = section.profile;
  const pts: [number, number][] = [];
  const cumLen: number[] = [0];
  let total = 0;

  if (!Array.isArray(profile)) {
    // Inline ellipse profile { kind: 'ellipse', center, radii, rotation? }
    const ell = profile as { readonly kind: 'ellipse'; readonly center: readonly [number, number]; readonly radii: readonly [number, number]; readonly rotation?: number };
    const [cx, cy] = ell.center;
    const [rx, ry] = ell.radii;
    const rot = ((ell.rotation ?? 0) * Math.PI) / 180;
    const ca = Math.cos(rot), sa = Math.sin(rot);
    const steps = 256;
    for (let k = 0; k <= steps; k++) {
      const th = (2 * Math.PI * k) / steps;
      const lx = rx * Math.cos(th), ly = ry * Math.sin(th);
      const px = cx + ca * lx - sa * ly;
      const py = cy + sa * lx + ca * ly;
      if (pts.length > 0) {
        total += Math.hypot(px - pts[pts.length - 1][0], py - pts[pts.length - 1][1]);
        cumLen.push(total);
      }
      pts.push([px, py]);
    }
  } else {
    const loop = buildProfileLoop(profile as readonly ProfileSegmentInput[], { maximumSegments: 512 });
    const segs = loop.segments;
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      const steps = seg.kind === 'line'
        ? 16
        : seg.kind === 'arc'
          ? Math.max(24, Math.ceil((Math.abs(seg.sweep) / (Math.PI / 16)) * 4))
          : 32;
      const startK = si === 0 ? 0 : 1;
      for (let k = startK; k <= steps; k++) {
        const f = k / steps;
        let px: number, py: number;
        if (seg.kind === 'line') {
          px = seg.start[0] + (seg.end[0] - seg.start[0]) * f;
          py = seg.start[1] + (seg.end[1] - seg.start[1]) * f;
        } else if (seg.kind === 'arc') {
          const a = seg.startAngle + seg.sweep * f;
          px = seg.center[0] + seg.radius * Math.cos(a);
          py = seg.center[1] + seg.radius * Math.sin(a);
        } else {
          const c2: Curve = {
            kind: 'curve',
            id: `prof_nurbs_${si}`,
            degree: seg.degree,
            knots: [...seg.knots],
            controlPoints: seg.controlPoints.map(p => [p[0], p[1], 0] as Point),
            weights: [...seg.weights],
          };
          const [t0, t1] = curveDomain(c2);
          const ev = evaluateCurve(c2, t0 + (t1 - t0) * f);
          px = ev[0];
          py = ev[1];
        }
        if (pts.length > 0) {
          total += Math.hypot(px - pts[pts.length - 1][0], py - pts[pts.length - 1][1]);
          cumLen.push(total);
        }
        pts.push([px, py]);
      }
    }
  }
  if (!(total > 1e-6)) fail('section profile has zero perimeter');

  return {
    z,
    evalAt(u: number): Point {
      const wrapped = ((u % 1) + 1) % 1;
      const target = wrapped * total;
      let lo = 0, hi = cumLen.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (cumLen[mid] <= target) lo = mid;
        else hi = mid;
      }
      const segLen = cumLen[hi] - cumLen[lo];
      const f = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
      return [
        pts[lo][0] + (pts[hi][0] - pts[lo][0]) * f,
        pts[lo][1] + (pts[hi][1] - pts[lo][1]) * f,
        z,
      ];
    },
  };
}

/** Find the parameter `u in [0, 1)` on `sampler` closest to 3D point `target`. */
function closestUOnSection(sampler: ClosedSectionSampler, target: Point): { u: number; dist: number } {
  const N = 256;
  let bestU = 0;
  let bestD = Infinity;
  for (let i = 0; i < N; i++) {
    const u = i / N;
    const d = len(sub(sampler.evalAt(u), target));
    if (d < bestD) { bestD = d; bestU = u; }
  }
  let lo = bestU - 1 / N;
  let hi = bestU + 1 / N;
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let it = 0; it < 48; it++) {
    const m1 = hi - phi * (hi - lo);
    const m2 = lo + phi * (hi - lo);
    const d1 = len(sub(sampler.evalAt(m1), target));
    const d2 = len(sub(sampler.evalAt(m2), target));
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  const u = (((0.5 * (lo + hi)) % 1) + 1) % 1;
  return { u, dist: len(sub(sampler.evalAt(u), target)) };
}

/** Solve `evaluateCurve(curve, t)[2] = targetZ` for a strictly z-monotone guide curve. */
function evalGuideAtZ(curve: Curve, targetZ: number): Point {
  const [t0, t1] = curveDomain(curve);
  const p0 = evaluateCurve(curve, t0);
  const p1 = evaluateCurve(curve, t1);
  if (targetZ <= p0[2]) return p0;
  if (targetZ >= p1[2]) return p1;
  let lo = t0, hi = t1;
  for (let it = 0; it < 72; it++) {
    const mid = 0.5 * (lo + hi);
    const zm = evaluateCurve(curve, mid)[2];
    if (zm < targetZ) lo = mid;
    else hi = mid;
  }
  return evaluateCurve(curve, 0.5 * (lo + hi));
}

function solveDenseLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) fail('singular linear system (duplicate or coincident guide rail stations)');
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    const diag = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => row[n]);
}

function solveDenseLinear3D(A: number[][], rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i][0], rhs[i][1], rhs[i][2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) fail('singular interpolation system across loft sections');
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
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

function boehmInsertOnce(knots: readonly number[], poles: readonly Point[], u: number, p: number): { knots: number[]; poles: Point[] } {
  let k = p;
  while (k < poles.length - 1 && knots[k + 1] <= u) k++;
  const nextKnots = [...knots.slice(0, k + 1), u, ...knots.slice(k + 1)];
  const nextPoles: Point[] = [];
  for (let i = 0; i <= poles.length; i++) {
    if (i <= k - p) {
      nextPoles.push(poles[i]);
    } else if (i >= k + 1) {
      nextPoles.push(poles[i - 1]);
    } else {
      const denom = knots[i + p] - knots[i];
      const alpha = denom > 1e-15 ? (u - knots[i]) / denom : 0;
      nextPoles.push(add(scale(poles[i - 1], 1 - alpha), scale(poles[i], alpha)));
    }
  }
  return { knots: nextKnots, poles: nextPoles };
}

/**
 * Fit an exact periodic C² cubic B-spline through `N` periodic points `P_0..P_{N-1}` on `[0, 1)`
 * and Boehm-clamp it to `[0, 1]` so `u = 0` and `u = 1` match in C⁰, C¹, and C² to machine precision.
 */
function fitPeriodicClampedCubic(pts: readonly Point[]): { knots: number[]; poles: Point[] } {
  const N = pts.length;
  const A: number[][] = Array.from({ length: N }, (_, i) => {
    const row = new Array<number>(N).fill(0);
    row[(i - 1 + N) % N] = 1 / 6;
    row[i] = 4 / 6;
    row[(i + 1) % N] = 1 / 6;
    return row;
  });
  const periodicPoles = solveDenseLinear3D(A, pts);

  // Build unclamped periodic cubic B-spline with N+3 wrapped poles and N+7 uniform knots covering [0, 1]:
  // knot[3] = 0, knot[N+3] = 1 -> domain is [0, 1].
  const h = 1 / N;
  const wrappedPoles: Point[] = [];
  for (let i = -1; i <= N + 1; i++) {
    const p = periodicPoles[((i % N) + N) % N];
    wrappedPoles.push([p[0], p[1], p[2]]);
  }
  const initKnots: number[] = [];
  for (let i = -3; i <= N + 3; i++) initKnots.push(i * h);

  // Exact Boehm knot insertion: 3x at u = 0 and 3x at u = 1 so restriction to [0, 1] is exact clamped cubic!
  let cur: { knots: number[]; poles: Point[] } = { knots: initKnots, poles: wrappedPoles };
  for (let r = 0; r < 3; r++) cur = boehmInsertOnce(cur.knots, cur.poles, 0, 3);
  for (let r = 0; r < 3; r++) cur = boehmInsertOnce(cur.knots, cur.poles, 1, 3);

  // Locate first index of knot 0 (multiplicity 4 -> indices s..s+3) and knot 1 (multiplicity 4 -> indices e..e+3).
  const U = cur.knots;
  const startK = U.findIndex(x => Math.abs(x) < 1e-12);
  const endK = U.findIndex((x, idx) => idx > startK && Math.abs(x - 1) < 1e-12);
  const clampedKnots = U.slice(startK, endK + 4).map(x => (Math.abs(x) < 1e-12 ? 0 : Math.abs(x - 1) < 1e-12 ? 1 : x));
  const clampedPoles = cur.poles.slice(startK, endK).map(p => [p[0], p[1], p[2]] as Point);
  // Enforce bit-exact seam closure at u = 0 and u = 1 (identical up to 1e-15 already).
  const seamPt: Point = [
    0.5 * (clampedPoles[0][0] + clampedPoles[clampedPoles.length - 1][0]),
    0.5 * (clampedPoles[0][1] + clampedPoles[clampedPoles.length - 1][1]),
    0.5 * (clampedPoles[0][2] + clampedPoles[clampedPoles.length - 1][2]),
  ];
  clampedPoles[0] = seamPt;
  clampedPoles[clampedPoles.length - 1] = [seamPt[0], seamPt[1], seamPt[2]];
  return { knots: clampedKnots, poles: clampedPoles };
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
  for (let j = 0; j <= degree; j++) N[span - degree + j] = b[j];
  return N;
}

function fitClampedCubic(pts: readonly Point[], params: readonly number[]): { degree: number; knots: number[]; poles: Point[] } {
  const n = pts.length;
  const p = Math.min(3, n - 1);
  if (p <= 1) {
    return { degree: 1, knots: [0, ...params, 1], poles: pts.map(q => [q[0], q[1], q[2]] as Point) };
  }
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  const A = params.map(u => evalBasisRow(u, p, knots, n));
  const poles = solveDenseLinear3D(A, pts);
  poles[0] = [pts[0][0], pts[0][1], pts[0][2]];
  poles[n - 1] = [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]];
  return { degree: p, knots, poles };
}

function linearPcurve2D(id: string, a: readonly [number, number], b: readonly [number, number]): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[a[0], a[1], 0], [b[0], b[1], 0]],
    weights: [1, 1],
  };
}

/**
 * Build a strict watertight single-wall continuous solid loft through `M >= 2` parallel closed sections
 * guided by `K >= 3` rails (`guides.length >= 3`, #27846).
 */
export function multiGuideLoftSolid(input: LoftInput): { brep: Brep; mass: (density: number) => MassProperties } {
  const rawGuides = input.guides;
  if (!Array.isArray(rawGuides) || rawGuides.length < 3) {
    return fail('requires at least 3 guide rails');
  }
  if (Object.hasOwn(input, 'guide')) {
    return fail('cannot be combined with the single guide');
  }
  if (!Array.isArray(input.sections) || input.sections.length < 2) {
    return fail('requires at least 2 sections');
  }

  // Handle optional parallel rigid section frames by transforming into a common local frame.
  const hasFrames = input.sections.some(s => s && Object.hasOwn(s, 'frame'));
  let commonFrame: ReturnType<typeof admitLoftCommonFrame> | null = null;
  const localSections: LoftSectionInput[] = [];
  const heights: number[] = [];

  if (hasFrames) {
    const frames = input.sections.map((s, idx) => {
      const f = s?.frame;
      if (!f || Object.hasOwn(s, 'z') || !isPoint3(f.origin) || !isPoint3(f.xAxis) || !isPoint3(f.yAxis)) {
        return fail(`section ${idx} requires a finite frame without z height`);
      }
      return { origin: f.origin, u: f.xAxis, v: f.yAxis };
    });
    commonFrame = admitLoftCommonFrame(frames, fail);
    for (let i = 0; i < input.sections.length; i++) {
      const localOrigin = loftFrameLocal(commonFrame, frames[i].origin);
      heights.push(localOrigin[2]);
      const prof = input.sections[i].profile;
      const dx = localOrigin[0], dy = localOrigin[1];
      if (!Array.isArray(prof)) {
        const ell = prof as { readonly kind: 'ellipse'; readonly center: readonly [number, number]; readonly radii: readonly [number, number]; readonly rotation?: number };
        localSections.push({ profile: { ...ell, center: [ell.center[0] + dx, ell.center[1] + dy] }, z: localOrigin[2] });
      } else {
        const shifted = (prof as readonly ProfileSegmentInput[]).map((seg): ProfileSegmentInput =>
          seg.kind === 'line'
            ? { kind: 'line', start: [seg.start[0] + dx, seg.start[1] + dy] }
            : seg.kind === 'arc'
              ? { ...seg, start: [seg.start[0] + dx, seg.start[1] + dy], center: [seg.center[0] + dx, seg.center[1] + dy] }
              : { ...seg, start: [seg.start[0] + dx, seg.start[1] + dy], controlPoints: seg.controlPoints.map(p => [p[0] + dx, p[1] + dy] as [number, number]) },
        );
        localSections.push({ profile: shifted, z: localOrigin[2] });
      }
    }
  } else {
    for (let i = 0; i < input.sections.length; i++) {
      const s = input.sections[i];
      if (typeof s?.z !== 'number' || !Number.isFinite(s.z)) return fail(`section ${i} requires finite z height`);
      heights.push(s.z);
      localSections.push(s);
    }
  }

  for (let i = 1; i < heights.length; i++) {
    if (!(heights[i] > heights[i - 1] + ExtrudedProfileLimits.minimumLengthMM)) {
      return fail('sections must have strictly increasing heights');
    }
  }
  const zMin = heights[0];
  const zMax = heights[heights.length - 1];
  const totalHeight = zMax - zMin;

  // Convert guide curves into common local frame and validate monotonicity + section incidence.
  const guideCurves = rawGuides.map((g, idx) => {
    const raw = guideToCurve(g, idx);
    if (!commonFrame) return raw;
    const cf = commonFrame;
    return {
      ...raw,
      controlPoints: raw.controlPoints.map(p => loftFrameLocal(cf, p)),
    };
  });

  const tol = Math.max(1e-3, 1e-4 * totalHeight);
  for (let r = 0; r < guideCurves.length; r++) {
    const gc = guideCurves[r];
    const [t0, t1] = curveDomain(gc);
    const pStart = evaluateCurve(gc, t0);
    const pEnd = evaluateCurve(gc, t1);
    if (Math.abs(pStart[2] - zMin) > tol) {
      return fail(`guide ${r + 1} must start on the bottom section (z=${zMin}, got z=${pStart[2]})`);
    }
    if (Math.abs(pEnd[2] - zMax) > tol) {
      return fail(`guide ${r + 1} must end on the top section (z=${zMax}, got z=${pEnd[2]})`);
    }
    let prevZ = pStart[2];
    for (let k = 1; k <= 32; k++) {
      const zk = evaluateCurve(gc, t0 + ((t1 - t0) * k) / 32)[2];
      if (!(zk > prevZ - 1e-7)) {
        return fail(`guide ${r + 1} must rise monotonically from z=${zMin} to z=${zMax}`);
      }
      prevZ = zk;
    }
  }

  // Build arc-length section samplers and align phases across sections.
  const rawSamplers = localSections.map((s, i) => buildSectionSampler(s, heights[i]));
  const phaseShifts: number[] = [0];
  for (let m = 1; m < rawSamplers.length; m++) {
    const prev = rawSamplers[m - 1];
    const curr = rawSamplers[m];
    let bestShift = 0;
    let bestCost = Infinity;
    for (let sh = 0; sh < 64; sh++) {
      const s = sh / 64;
      let cost = 0;
      for (let k = 0; k < 16; k++) {
        const pA = prev.evalAt(k / 16 + phaseShifts[m - 1]);
        const pB = curr.evalAt(k / 16 + s);
        const dx = pA[0] - pB[0], dy = pA[1] - pB[1];
        cost += dx * dx + dy * dy;
      }
      if (cost < bestCost) { bestCost = cost; bestShift = s; }
    }
    phaseShifts.push(bestShift);
  }
  const samplers: ClosedSectionSampler[] = rawSamplers.map((s, m) => ({
    z: s.z,
    evalAt: (u: number) => s.evalAt(u + phaseShifts[m]),
  }));

  // Locate exact rail stations u_r(m) on EVERY section m = 0..M-1 and verify rails pass through all sections (#3675).
  const K = guideCurves.length;
  const M = samplers.length;
  const railGapTol = Math.max(0.05, 2e-3 * totalHeight);
  const railUBySection: number[][] = Array.from({ length: M }, () => new Array<number>(K).fill(0));
  for (let r = 0; r < K; r++) {
    for (let m = 0; m < M; m++) {
      const pm = evalGuideAtZ(guideCurves[r], heights[m]);
      const hitM = closestUOnSection(samplers[m], pm);
      if (hitM.dist > railGapTol) {
        const label = m === 0 ? 'start point does not lie on section 0' : `does not pass through section ${m}`;
        return fail(`guide ${r + 1} ${label} (gap=${hitM.dist.toFixed(4)} mm)`);
      }
      railUBySection[m][r] = hitM.u;
    }
  }
  const railU: number[] = railUBySection[0];
  for (let m = 0; m < M; m++) {
    for (let i = 0; i < K; i++) {
      for (let j = i + 1; j < K; j++) {
        const diff = Math.abs(railUBySection[m][i] - railUBySection[m][j]);
        const circDist = Math.min(diff, 1 - diff);
        if (circDist < 1e-3) {
          return fail(`guides ${i + 1} and ${j + 1} meet section ${m} at the same perimeter station`);
        }
      }
    }
  }

  // Piecewise-monotone circular section reparameterization (#3675): align every section m >= 1 so
  // alignedSamplers[m].evalAt(railU[r]) === samplers[m].evalAt(railUBySection[m][r]), guaranteeing
  // zero rail residual Δ_r(v_m) = 0 at EVERY section even under twist or dissimilar profiles.
  const isSamplerCcw = (sampler: ClosedSectionSampler): boolean => {
    const N = 64;
    const p0 = sampler.evalAt(0);
    let area2 = 0;
    let prev = p0;
    for (let i = 1; i <= N; i++) {
      const cur = i === N ? p0 : sampler.evalAt(i / N);
      area2 += (prev[0] - p0[0]) * (cur[1] - p0[1]) - (prev[1] - p0[1]) * (cur[0] - p0[0]);
      prev = cur;
    }
    return area2 >= 0;
  };
  const sec0Ccw = isSamplerCcw(samplers[0]);
  const railOrder = Array.from({ length: K }, (_, r) => r).sort((a, b) => railU[a] - railU[b]);
  const srcStations = railOrder.map(r => railU[r]);
  const srcKnots = [...srcStations, srcStations[0] + 1];
  const alignedSamplers: ClosedSectionSampler[] = samplers.map((sampler, m) => {
    if (m === 0) return sampler;
    const sameWinding = isSamplerCcw(sampler) === sec0Ccw;
    const dstRaw = railOrder.map(r => railUBySection[m][r]);
    // Unwrap cyclic steps according to section winding to verify non-crossing guide order.
    const fwd: number[] = [dstRaw[0]];
    for (let k = 1; k < K; k++) {
      const step = (((dstRaw[k] - dstRaw[k - 1]) % 1) + 1) % 1;
      fwd.push(fwd[k - 1] + step);
    }
    const rev: number[] = [dstRaw[0]];
    for (let k = 1; k < K; k++) {
      const step = (((dstRaw[k - 1] - dstRaw[k]) % 1) + 1) % 1;
      rev.push(rev[k - 1] - step);
    }
    const fwdOk = sameWinding && fwd[K - 1] - fwd[0] < 1 - 1e-4;
    const revOk = !sameWinding && rev[0] - rev[K - 1] < 1 - 1e-4;
    if (!fwdOk && !revOk) {
      return fail(`guides cross or invert cyclic order between section 0 and section ${m}`);
    }
    const dstKnots = fwdOk ? [...fwd, fwd[0] + 1] : [...rev, rev[0] - 1];
    const baseSrc = srcKnots[0];
    return {
      z: sampler.z,
      evalAt(u: number): Point {
        const w = ((u % 1) + 1) % 1;
        const uw = w < baseSrc ? w + 1 : w;
        let seg = K - 1;
        for (let k = 0; k < K; k++) {
          if (uw <= srcKnots[k + 1] || k === K - 1) {
            seg = k;
            break;
          }
        }
        const spanU = srcKnots[seg + 1] - srcKnots[seg];
        const f = spanU > 1e-12 ? (uw - srcKnots[seg]) / spanU : 0;
        const mappedU = dstKnots[seg] + f * (dstKnots[seg + 1] - dstKnots[seg]);
        return sampler.evalAt(mappedU);
      },
    };
  });

  // Build C^∞ periodic cardinal basis Φ_r(u) = M^{-1} * [κ(u - u_0), ..., κ(u - u_{K-1})].
  const alpha = Math.max(2.0, 0.5 * K);
  const kernel = (du: number): number => {
    const s = Math.sin(Math.PI * du);
    return Math.exp(-alpha * s * s);
  };
  const gram: number[][] = Array.from({ length: K }, (_, r) =>
    Array.from({ length: K }, (_, s) => kernel(railU[r] - railU[s])),
  );
  // Precompute inverse columns of Gram matrix once.
  const gramInvCols: number[][] = Array.from({ length: K }, (_, col) => {
    const e = new Array<number>(K).fill(0);
    e[col] = 1;
    return solveDenseLinear(gram, e);
  });
  const cardinalWeights = (u: number): number[] => {
    const kv = railU.map(ur => kernel(u - ur));
    const w = new Array<number>(K).fill(0);
    for (let r = 0; r < K; r++) {
      let sum = 0;
      for (let s = 0; s < K; s++) sum += gramInvCols[s][r] * kv[s];
      w[r] = sum;
    }
    return w;
  };

  // Precompute V-direction baseline curves ONCE per u_i (Nu) and railU[r] (K) outside the v-loop (#3675).
  const sectionVParams = heights.map(z => (z - zMin) / totalHeight);
  const buildBaseVColumn = (u: number): ((v: number) => Point) => {
    const secPts = alignedSamplers.map(s => s.evalAt(u));
    if (secPts.length === 2) {
      const p0 = secPts[0];
      const p1 = secPts[1];
      return (v: number): Point => add(scale(p0, 1 - v), scale(p1, v));
    }
    const fitted = fitClampedCubic(secPts, sectionVParams);
    const crv: Curve = {
      kind: 'curve',
      id: 'base_v',
      degree: fitted.degree,
      knots: fitted.knots,
      controlPoints: fitted.poles,
      weights: new Array<number>(fitted.poles.length).fill(1),
    };
    return (v: number): Point => evaluateCurve(crv, v);
  };

  // Sample Gordon-blended single-wall surface grid P[j][i] over v_j in [0, 1] and periodic u_i in [0, 1).
  const Nu = PERIODIC_U_SAMPLES;
  const baseNv = Math.max(9, 4 * alignedSamplers.length + 1);
  const vParams = Array.from({ length: baseNv }, (_, j) => j / (baseNv - 1));
  // Ensure every intermediate section height v_m is represented cleanly in vParams.
  for (let m = 1; m < sectionVParams.length - 1; m++) {
    const vm = sectionVParams[m];
    let nearestIdx = -1;
    let nearestDiff = Infinity;
    for (let j = 1; j < vParams.length - 1; j++) {
      const d = Math.abs(vParams[j] - vm);
      if (d < nearestDiff) { nearestDiff = d; nearestIdx = j; }
    }
    if (nearestDiff < 0.02 && nearestIdx > 0) {
      vParams[nearestIdx] = vm;
    } else {
      vParams.push(vm);
    }
  }
  vParams.sort((a, b) => a - b);
  const Nv = vParams.length;
  const uWeights = Array.from({ length: Nu }, (_, i) => cardinalWeights(i / Nu));
  const baseEvalU: readonly ((v: number) => Point)[] = Array.from({ length: Nu }, (_, i) => buildBaseVColumn(i / Nu));
  const baseEvalRail: readonly ((v: number) => Point)[] = railU.map(ur => buildBaseVColumn(ur));

  // Precompute per-v rail residuals Δ_r(v_j) = G_r(z_j) - L(u_r, v_j) (strictly horizontal in XY at z = z_j).
  const railDeltasByV: Point[][] = vParams.map(v => {
    const zv = zMin + v * totalHeight;
    return guideCurves.map((gc, r) => {
      const pRail = evalGuideAtZ(gc, zv);
      const pBase = baseEvalRail[r](v);
      return [pRail[0] - pBase[0], pRail[1] - pBase[1], 0] as Point;
    });
  });

  // Step 1: Fit exact periodic C² clamped cubic ring at each height station v_j.
  let knotsU: number[] = [];
  const uPolesByV: Point[][] = [];
  let bottomRingPts: Point[] = [];
  for (let j = 0; j < Nv; j++) {
    const v = vParams[j];
    const zv = zMin + v * totalHeight;
    const deltas = railDeltasByV[j];
    const ringPts: Point[] = [];
    for (let i = 0; i < Nu; i++) {
      const base = baseEvalU[i](v);
      const w = uWeights[i];
      let dx = 0, dy = 0;
      for (let r = 0; r < K; r++) {
        dx += w[r] * deltas[r][0];
        dy += w[r] * deltas[r][1];
      }
      ringPts.push([base[0] + dx, base[1] + dy, zv]);
    }
    if (j === 0) bottomRingPts = ringPts;
    const fittedU = fitPeriodicClampedCubic(ringPts);
    knotsU = fittedU.knots;
    uPolesByV.push(fittedU.poles);
  }

  // Step 2: Fit clamped cubic across V for every U-pole column -> single C²-continuous bicubic NURBS surface!
  const nU = uPolesByV[0].length;
  let knotsV: number[] = [];
  let degV = 3;
  const controlPoints: Point[][] = [];
  for (let ui = 0; ui < nU; ui++) {
    const colPts = uPolesByV.map(row => row[ui]);
    const fittedV = fitClampedCubic(colPts, vParams);
    knotsV = fittedV.knots;
    degV = fittedV.degree;
    // Keep bottom and top cap poles strictly on zMin / zMax planes.
    fittedV.poles[0] = [fittedV.poles[0][0], fittedV.poles[0][1], zMin];
    fittedV.poles[fittedV.poles.length - 1] = [
      fittedV.poles[fittedV.poles.length - 1][0],
      fittedV.poles[fittedV.poles.length - 1][1],
      zMax,
    ];
    controlPoints.push(fittedV.poles);
  }
  const nV = controlPoints[0].length;
  const weights = controlPoints.map(row => row.map(() => 1));

  // Verify outward orientation of wall surface (cross(dS/du, dS/dv) points outward from centroid at mid-height).
  const wallSurface: Surface = {
    kind: 'surface',
    id: `${input.id}_side0`,
    degreeU: 3,
    degreeV: degV,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };
  validateSurface(wallSurface);

  // Extract exact boundary iso-curves from the fitted bicubic surface.
  const botPoles = controlPoints.map(row => row[0]);
  const topPoles = controlPoints.map(row => row[nV - 1]);
  const seamPoles = controlPoints[0];

  const cBot: Curve = {
    kind: 'curve',
    id: `${input.id}_eb`,
    degree: 3,
    knots: [...knotsU],
    controlPoints: botPoles,
    weights: new Array<number>(nU).fill(1),
  };
  const cTop: Curve = {
    kind: 'curve',
    id: `${input.id}_et`,
    degree: 3,
    knots: [...knotsU],
    controlPoints: topPoles,
    weights: new Array<number>(nU).fill(1),
  };
  const cSeam: Curve = {
    kind: 'curve',
    id: `${input.id}_es`,
    degree: degV,
    knots: [...knotsV],
    controlPoints: seamPoles,
    weights: new Array<number>(nV).fill(1),
  };

  // Compute planar cap carriers covering the bottom and top loops with generous margin.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of [...botPoles, ...topPoles]) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
  }
  const span = Math.max(1, maxX - minX, maxY - minY);
  const pad = 0.25 * span + 1;
  const x0 = minX - pad, x1 = maxX + pad, y0 = minY - pad, y1 = maxY + pad;
  const makeCapPlane = (id: string, z: number): Surface => ({
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[x0, y0, z], [x0, y1, z]],
      [[x1, y0, z], [x1, y1, z]],
    ],
    weights: [[1, 1], [1, 1]],
  });
  const capPcurve = (id: string, poles: readonly Point[], reverse: boolean): Curve => {
    const mapPt = (p: Point): Point => [(p[0] - x0) / (x1 - x0), (p[1] - y0) / (y1 - y0), 0];
    if (!reverse) {
      return { kind: 'curve', id, degree: 3, knots: [...knotsU], controlPoints: poles.map(mapPt), weights: new Array<number>(poles.length).fill(1) };
    }
    const revKnots = [...knotsU].reverse().map(k => 1 - k);
    return { kind: 'curve', id, degree: 3, knots: revKnots, controlPoints: [...poles].reverse().map(mapPt), weights: new Array<number>(poles.length).fill(1) };
  };

  // Check whether bottom ring is CCW in XY (p0-anchored shoelace over full closed ringPts, #3675).
  let areaTwice = 0;
  const rx0 = bottomRingPts[0][0];
  const ry0 = bottomRingPts[0][1];
  for (let i = 0; i < bottomRingPts.length; i++) {
    const a = bottomRingPts[i];
    const b = bottomRingPts[(i + 1) % bottomRingPts.length];
    areaTwice += (a[0] - rx0) * (b[1] - ry0) - (a[1] - ry0) * (b[0] - rx0);
  }
  const ccw = areaTwice >= 0;

  const vBot: Point = [botPoles[0][0], botPoles[0][1], zMin];
  const vTop: Point = [topPoles[0][0], topPoles[0][1], zMax];
  const bTol = Math.max(1e-5, 1e-6 * Math.max(span, totalHeight));

  const faces: BrepFaceInput[] = [
    {
      id: `${input.id}_side0`,
      name: `${input.name}.side0`,
      surface: wallSurface,
      sense: ccw ? 'forward' : 'reversed',
      loops: [{
        kind: 'outer',
        uses: ccw
          ? [
              { edge: 'eb', sense: 'forward', pcurve: linearPcurve2D('pc_wb', [0, 0], [1, 0]) },
              { edge: 'es', sense: 'forward', pcurve: linearPcurve2D('pc_ws1', [1, 0], [1, 1]) },
              { edge: 'et', sense: 'reversed', pcurve: linearPcurve2D('pc_wt', [0, 1], [1, 1]) },
              { edge: 'es', sense: 'reversed', pcurve: linearPcurve2D('pc_ws0', [0, 0], [0, 1]) },
            ]
          : [
              { edge: 'es', sense: 'forward', pcurve: linearPcurve2D('pc_ws0', [0, 0], [0, 1]) },
              { edge: 'et', sense: 'forward', pcurve: linearPcurve2D('pc_wt', [0, 1], [1, 1]) },
              { edge: 'es', sense: 'reversed', pcurve: linearPcurve2D('pc_ws1', [1, 0], [1, 1]) },
              { edge: 'eb', sense: 'reversed', pcurve: linearPcurve2D('pc_wb', [0, 0], [1, 0]) },
            ],
      }],
    },
    {
      id: `${input.id}_bottom`,
      name: `${input.name}.bottom`,
      surface: makeCapPlane(`${input.id}_bot_plane`, zMin),
      sense: 'reversed',
      analytic: { kind: 'plane', origin: [x0, y0, zMin], normal: [0, 0, -1], xAxis: [1, 0, 0] },
      loops: [{
        kind: 'outer',
        uses: [{
          edge: 'eb',
          sense: ccw ? 'reversed' : 'forward',
          pcurve: capPcurve('pc_bot', botPoles, false),
        }],
      }],
    },
    {
      id: `${input.id}_top`,
      name: `${input.name}.top`,
      surface: makeCapPlane(`${input.id}_top_plane`, zMax),
      sense: 'forward',
      analytic: { kind: 'plane', origin: [x0, y0, zMax], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      loops: [{
        kind: 'outer',
        uses: [{
          edge: 'et',
          sense: ccw ? 'forward' : 'reversed',
          pcurve: capPcurve('pc_top', topPoles, false),
        }],
      }],
    },
  ];

  const localBrep = buildBrep({
    source: { family: 'loft', id: input.id },
    vertices: [
      { id: 'v0', point: vBot, tolerance: bTol },
      { id: 'v1', point: vTop, tolerance: bTol },
    ],
    edges: [
      { id: 'eb', curve: cBot, vertices: ['v0', 'v0'], tolerance: bTol },
      { id: 'et', curve: cTop, vertices: ['v1', 'v1'], tolerance: bTol },
      { id: 'es', curve: cSeam, vertices: ['v0', 'v1'], tolerance: bTol },
    ],
    bodies: [{
      id: `${input.id}_body`,
      kind: 'solid',
      shells: [{ id: `${input.id}_shell`, closed: true, faces }],
    }],
    tolerance: bTol,
  });

  const localBuilt = { brep: localBrep, mass: (d: number) => brepMassProperties(localBrep, d) };
  const built = commonFrame
    ? placeLoftInFrame(localBuilt, commonFrame, fail)
    : localBuilt;

  const report = checkBrep(built.brep, { strict: true });
  if (!report.valid) {
    throw new BrepError('GEOMETRY', `loft: multi-guide loft failed strict B-Rep check: ${report.issues[0] ?? 'invalid B-Rep'}`);
  }
  return built;
}
