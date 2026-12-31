import { fmtCurveNum } from '../sharedHelpers.js';
import type { DocPlane, ModelNode, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  buildSketchPlane,
  cross3,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  planeFor,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { buildOpenLoopSweepCurvePath } from './sketchCurveChain.js';
import { resolveImplicitOpenSpline } from './pathAndSweepBuilders.js';
import type { SketchRecord } from './types.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Point3 = [number, number, number];
type LoftNodeGuide = NonNullable<Extract<ModelNode, { kind: 'loft' }>['guide']>;
type LoftNodeGuides = NonNullable<Extract<ModelNode, { kind: 'loft' }>['guides']>;

function clampedUniformKnots(count: number, degree: number): number[] {
  const interior = count - degree - 1;
  const knots: number[] = [];
  for (let i = 0; i <= degree; i++) knots.push(0);
  for (let i = 1; i <= interior; i++) knots.push(i / (interior + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);
  return knots;
}

function projectWorldPointToLoftLocal(
  p: Point3,
  refPlane: DocPlane,
  refYAxis: readonly [number, number, number],
): Point3 {
  return [
    dot3(p, refPlane.xAxis),
    dot3(p, refYAxis),
    dot3(p, refPlane.normal),
  ];
}

function parseInlinePointList3D(raw: string, env: Readonly<Record<string, number>>, label: string): Point3[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`${label} expected [[x,y,z], ...], got "${raw}"`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length < 2) {
    throw new Error(`${label} requires at least 2 finite 3D points`);
  }
  const pts: Point3[] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`${label} expected [x,y,z] point, got "${item}"`);
    }
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 3) {
      throw new Error(`${label} points must have exactly 3 coordinates [x,y,z], got "${item}"`);
    }
    const x = evalLengthExpr(coords[0], env, label);
    const y = evalLengthExpr(coords[1], env, label);
    const z = evalLengthExpr(coords[2], env, label);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`${label} coordinates must be finite`);
    }
    pts.push([x, y, z]);
  }
  return pts;
}

interface ParsedGuideCurveData {
  readonly controlPoints: Point3[];
  readonly degree?: number;
  readonly knots?: number[];
  readonly weights?: number[];
}

function isStandardBezierKnots(knots: readonly number[], degree: number): boolean {
  const expectedLen = (degree + 1) * 2;
  if (knots.length !== expectedLen) return false;
  for (let i = 0; i <= degree; i++) {
    if (knots[i] !== 0 || knots[degree + 1 + i] !== 1) return false;
  }
  return true;
}

function parseFiniteNumberList(raw: string, label: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`${label} expected [n1, n2, ...], got "${raw}"`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length === 0) {
    throw new Error(`${label} must not be empty`);
  }
  const out: number[] = [];
  for (const item of items) {
    const num = Number(item.trim());
    if (!Number.isFinite(num)) {
      throw new Error(`${label} entries must be finite numbers, got "${item}"`);
    }
    out.push(num);
  }
  return out;
}

function parseInlineNurbsGuide(
  trimmed: string,
  env: Readonly<Record<string, number>>,
  label: string,
): ParsedGuideCurveData {
  const m = trimmed.match(/^nurbs\(([\s\S]*)\)$/i);
  if (!m) {
    throw new Error(`${label} malformed nurbs(...) syntax, got "${trimmed}"`);
  }
  const entries = splitTopLevelCommas(m[1]);
  const kv: Record<string, string> = {};
  for (const entry of entries) {
    const eq = entry.indexOf('=');
    if (eq <= 0) {
      throw new Error(`${label} expected key=value inside nurbs(...), got "${entry}"`);
    }
    const key = entry.slice(0, eq).trim();
    const val = entry.slice(eq + 1).trim();
    if (!['pts', 'knots', 'degree', 'weights'].includes(key)) {
      throw new Error(`${label} unknown key "${key}" in nurbs(...) (allowed: pts, knots, degree, weights)`);
    }
    if (Object.hasOwn(kv, key)) {
      throw new Error(`${label} duplicate key "${key}" in nurbs(...)`);
    }
    kv[key] = val;
  }
  if (!kv.pts || !kv.knots || kv.degree === undefined) {
    throw new Error(`${label} nurbs(...) requires pts=[...], knots=[...], and degree=<1..5>`);
  }
  const pts = parseInlinePointList3D(kv.pts, env, `${label} pts`);
  const degree = Number(kv.degree);
  if (!Number.isFinite(degree) || !Number.isInteger(degree) || degree < 1 || degree > 5) {
    throw new Error(`${label} nurbs degree must be an integer in [1..5], got "${kv.degree}"`);
  }
  if (pts.length < degree + 1) {
    throw new Error(`${label} nurbs degree=${degree} needs at least ${degree + 1} control points (got ${pts.length})`);
  }
  const knots = parseFiniteNumberList(kv.knots, `${label} knots`);
  if (knots.length !== pts.length + degree + 1) {
    throw new Error(`${label} nurbs knots length (${knots.length}) must equal pts.length + degree + 1 (${pts.length + degree + 1})`);
  }
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] < knots[i - 1]) {
      throw new Error(`${label} nurbs knots must be non-decreasing`);
    }
  }
  let weights: number[] | undefined;
  if (kv.weights !== undefined) {
    weights = parseFiniteNumberList(kv.weights, `${label} weights`);
    if (weights.length !== pts.length) {
      throw new Error(`${label} nurbs weights length (${weights.length}) must equal pts.length (${pts.length})`);
    }
    if (weights.some((w) => !(w > 0))) {
      throw new Error(`${label} nurbs weights must be strictly positive finite numbers`);
    }
  }
  return { controlPoints: pts, degree, knots, ...(weights ? { weights } : {}) };
}

function evalBSplineBasisSpan(
  n: number,
  p: number,
  knots: readonly number[],
  u: number,
): { readonly span: number; readonly basis: number[] } {
  let span = p;
  if (u >= knots[n]) {
    span = n - 1;
  } else {
    while (span + 1 < n && knots[span + 1] <= u) span++;
  }
  const N = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  for (let j = 1; j <= p; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return { span, basis: N };
}

/**
 * Centripetal (alpha = 0.5) global B-spline curve interpolation (Piegl & Tiller Algorithm A9.1)
 * so inline 3D point lists `[[x,y,z], ...]` pass through every specified waypoint (#6029).
 */
export function interpolatePoints3DToNurbs(pts: readonly Point3[], label: string): SweepCurvePath {
  const n = pts.length;
  if (n < 2) {
    throw new Error(`${label} requires at least 2 finite 3D points`);
  }
  if (n === 2) {
    return {
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [
        [pts[0][0], pts[0][1], pts[0][2]],
        [pts[1][0], pts[1][1], pts[1][2]],
      ],
      weights: [1, 1],
    };
  }
  const params = new Array<number>(n).fill(0);
  let total = 0;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(
      pts[i][0] - pts[i - 1][0],
      pts[i][1] - pts[i - 1][1],
      pts[i][2] - pts[i - 1][2],
    );
    if (!(d > 1e-9)) {
      throw new Error(`${label} has duplicate consecutive 3D points at index ${i}`);
    }
    total += Math.sqrt(d);
    params[i] = total;
  }
  for (let i = 1; i < n - 1; i++) params[i] /= total;
  params[n - 1] = 1;

  const p = Math.min(3, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);

  // Assemble n x n B-spline collocation matrix A[k][i] = N_{i,p}(params[k]).
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const rhsX = pts.map((pt) => pt[0]);
  const rhsY = pts.map((pt) => pt[1]);
  const rhsZ = pts.map((pt) => pt[2]);

  for (let k = 0; k < n; k++) {
    const u = params[k];
    if (k === 0) {
      A[0][0] = 1;
      continue;
    }
    if (k === n - 1) {
      A[n - 1][n - 1] = 1;
      continue;
    }
    const { span, basis } = evalBSplineBasisSpan(n, p, knots, u);
    for (let j = 0; j <= p; j++) {
      A[k][span - p + j] = basis[j];
    }
  }

  // Gaussian elimination with partial pivoting across all 3 coordinates.
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(A[row][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivot = row;
      }
    }
    if (!(maxAbs > 1e-12)) {
      throw new Error(`${label} points form a singular interpolation system`);
    }
    if (pivot !== col) {
      [A[col], A[pivot]] = [A[pivot], A[col]];
      [rhsX[col], rhsX[pivot]] = [rhsX[pivot], rhsX[col]];
      [rhsY[col], rhsY[pivot]] = [rhsY[pivot], rhsY[col]];
      [rhsZ[col], rhsZ[pivot]] = [rhsZ[pivot], rhsZ[col]];
    }
    const diag = A[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = A[row][col] / diag;
      if (factor === 0) continue;
      A[row][col] = 0;
      for (let j = col + 1; j < n; j++) A[row][j] -= factor * A[col][j];
      rhsX[row] -= factor * rhsX[col];
      rhsY[row] -= factor * rhsY[col];
      rhsZ[row] -= factor * rhsZ[col];
    }
  }

  const controlPoints: Point3[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sx = rhsX[i], sy = rhsY[i], sz = rhsZ[i];
    for (let j = i + 1; j < n; j++) {
      const a = A[i][j];
      if (a === 0) continue;
      sx -= a * controlPoints[j][0];
      sy -= a * controlPoints[j][1];
      sz -= a * controlPoints[j][2];
    }
    const diag = A[i][i];
    controlPoints[i] = [sx / diag, sy / diag, sz / diag];
  }

  return {
    degree: p,
    knots,
    controlPoints,
    weights: controlPoints.map(() => 1),
  };
}

/**
 * Parses a 3D open NURBS curve from a `path`/`spline` sketch ref, inline `[[x,y,z], ...]`
 * (interpolated via centripetal global B-spline interpolation so curves pass through every waypoint),
 * or exact `nurbs(pts=[...], knots=[...], degree=<1..5>[, weights=[...]])` (raw control points).
 * Returns `'skip'` when referencing a sketch that already failed upstream.
 */
function extractOpenLoopCurvePath(sk: SketchRecord): {
  readonly degree: number;
  readonly knots: number[];
  readonly controlPoints: [number, number, number][];
  readonly weights: number[];
} | null {
  if (sk.splineSweepPath) {
    const sp = sk.splineSweepPath;
    return {
      degree: sp.degree,
      knots: [...sp.knots],
      controlPoints: sp.controlPoints.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
      weights: [...sp.weights],
    };
  }
  if (
    sk.profileNode.profile === 'loop' &&
    sk.profileNode.closed === false &&
    sk.profileNode.segments.length >= 1
  ) {
    const sp = buildOpenLoopSweepCurvePath(sk.profileNode, sk.plane);
    return {
      degree: sp.degree,
      knots: [...sp.knots],
      controlPoints: sp.controlPoints.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
      weights: [...sp.weights],
    };
  }
  return null;
}

function evalRationalNurbsPoint3D(
  curve: {
    readonly degree: number;
    readonly knots: readonly number[];
    readonly controlPoints: readonly (readonly [number, number, number])[];
    readonly weights: readonly number[];
  },
  u: number,
): [number, number, number] {
  const n = curve.controlPoints.length;
  const p = curve.degree;
  const { span, basis } = evalBSplineBasisSpan(n, p, curve.knots, u);
  let wx = 0, wy = 0, wz = 0, wSum = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const bw = basis[j] * curve.weights[idx];
    wx += bw * curve.controlPoints[idx][0];
    wy += bw * curve.controlPoints[idx][1];
    wz += bw * curve.controlPoints[idx][2];
    wSum += bw;
  }
  const inv = wSum > 1e-15 ? 1 / wSum : 1;
  return [wx * inv, wy * inv, wz * inv];
}

export function parseCurveSpec3D(
  raw: string,
  env: Readonly<Record<string, number>>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
  label: string,
): SweepCurvePath | 'skip' {
  const trimmed = raw.trim();
  if (/^nurbs\(/i.test(trimmed)) {
    const parsed = parseInlineNurbsGuide(trimmed, env, label);
    const pts = parsed.controlPoints;
    return {
      degree: parsed.degree!,
      knots: parsed.knots!,
      controlPoints: pts,
      weights: parsed.weights ?? pts.map(() => 1),
    };
  }
  if (trimmed.startsWith('[')) {
    const pts = parseInlinePointList3D(trimmed, env, label);
    return interpolatePoints3DToNurbs(pts, label);
  }
  if (!IDENT_RE.test(trimmed)) {
    throw new Error(`${label} must be a 3D point list [[x,y,z], ...], nurbs(...), or an open path/spline sketch ID, got "${raw}"`);
  }
  const sk = sketches.get(trimmed);
  if (!sk) {
    if (failedSketches.has(trimmed)) return 'skip';
    throw new Error(`Unknown curve sketch "${trimmed}" in ${label}`);
  }
  const openLoopCurve = extractOpenLoopCurvePath(sk);
  const implicitOpen = !sk.isPath ? resolveImplicitOpenSpline(sk) : null;
  if (implicitOpen?.openSweepPath) {
    return implicitOpen.openSweepPath;
  }
  if (!sk.isPath || (!openLoopCurve && (!sk.pathPoints3D || sk.pathPoints3D.length < 2))) {
    throw new Error(`${label} sketch "${trimmed}" must be an open path or spline sketch`);
  }
  if (openLoopCurve) return openLoopCurve;
  const pts = sk.pathPoints3D!.map((p) => [p[0], p[1], p[2]] as [number, number, number]);
  return interpolatePoints3DToNurbs(pts, label);
}

/**
 * Serializes a 3D NURBS curve compactly as `[[x,y,z], ...]` for exact 2-point straight lines
 * (idempotent under interpolation), or as exact `nurbs(pts=..., knots=..., degree=..., weights=...)`
 * for all curved splines so decompile -> recompile never double-interpolates control points.
 */
export function formatCurveSpec3D(curve: {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly (readonly [number, number, number])[];
  readonly weights: readonly number[];
}): string {
  const ptsStr = `[${curve.controlPoints.map((p) => `[${fmtCurveNum(p[0])}, ${fmtCurveNum(p[1])}, ${fmtCurveNum(p[2])}]`).join(', ')}]`;
  const hasUnitWeights = curve.weights.every((w) => Math.abs(w - 1) <= 1e-6);
  const isExactLine =
    curve.degree === 1 &&
    curve.controlPoints.length === 2 &&
    curve.knots.length === 4 &&
    Math.abs(curve.knots[0]) <= 1e-6 &&
    Math.abs(curve.knots[1]) <= 1e-6 &&
    Math.abs(curve.knots[2] - 1) <= 1e-6 &&
    Math.abs(curve.knots[3] - 1) <= 1e-6 &&
    hasUnitWeights;
  if (isExactLine) {
    return ptsStr;
  }
  const knotsStr = `[${curve.knots.map(fmtCurveNum).join(', ')}]`;
  const wArg = hasUnitWeights ? '' : `, weights=[${curve.weights.map(fmtCurveNum).join(', ')}]`;
  return `nurbs(pts=${ptsStr}, knots=${knotsStr}, degree=${curve.degree}${wArg})`;
}

function resolveGuideCurveData(
  raw: string,
  env: Readonly<Record<string, number>>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
  refPlane: DocPlane,
  refYAxis: readonly [number, number, number],
  label: string,
  worldCoords = false,
): ParsedGuideCurveData | 'skip' {
  const mapPt = (p: readonly [number, number, number]): Point3 => {
    const pt: Point3 = [p[0], p[1], p[2]];
    return worldCoords ? pt : projectWorldPointToLoftLocal(pt, refPlane, refYAxis);
  };
  const trimmed = raw.trim();
  if (/^nurbs\(/i.test(trimmed)) {
    const parsed = parseInlineNurbsGuide(trimmed, env, label);
    return {
      ...parsed,
      controlPoints: parsed.controlPoints.map(mapPt),
    };
  }
  if (trimmed.startsWith('[')) {
    const pts = parseInlinePointList3D(trimmed, env, label).map(mapPt);
    return { controlPoints: pts };
  }
  if (!IDENT_RE.test(trimmed)) {
    throw new Error(`${label} must be a 3D point list [[x,y,z], ...] or a path sketch identifier, got "${raw}"`);
  }
  const sk = sketches.get(trimmed);
  if (!sk) {
    if (failedSketches.has(trimmed)) return 'skip';
    throw new Error(`Unknown guide sketch "${trimmed}" in ${label}`);
  }
  const openLoopCurve = extractOpenLoopCurvePath(sk);
  const implicitOpen = !sk.isPath ? resolveImplicitOpenSpline(sk) : null;
  if (implicitOpen?.openSweepPath) {
    return {
      controlPoints: implicitOpen.openSweepPath.controlPoints.map(mapPt),
      degree: implicitOpen.openSweepPath.degree,
      knots: implicitOpen.openSweepPath.knots,
      weights: implicitOpen.openSweepPath.weights,
    };
  }
  if (!sk.isPath || (!openLoopCurve && (!sk.pathPoints3D || sk.pathPoints3D.length < 2))) {
    throw new Error(`${label} sketch "${trimmed}" must be a path or open spline sketch`);
  }
  if (openLoopCurve) {
    const isRational = openLoopCurve.weights.some((w) => Math.abs(w - 1) > 1e-9);
    if (!worldCoords && isRational) {
      const sampleCount = Math.max(9, openLoopCurve.controlPoints.length * 2 + 1);
      const u0 = openLoopCurve.knots[openLoopCurve.degree];
      const u1 = openLoopCurve.knots[openLoopCurve.controlPoints.length];
      const sampled: [number, number, number][] = [];
      for (let i = 0; i < sampleCount; i++) {
        const u = u0 + ((u1 - u0) * i) / (sampleCount - 1);
        sampled.push(evalRationalNurbsPoint3D(openLoopCurve, u));
      }
      const poly = interpolatePoints3DToNurbs(sampled, label);
      return {
        controlPoints: poly.controlPoints.map(mapPt),
        degree: poly.degree,
        knots: poly.knots,
        weights: poly.weights,
      };
    }
    return {
      controlPoints: openLoopCurve.controlPoints.map(mapPt),
      degree: openLoopCurve.degree,
      knots: openLoopCurve.knots,
      weights: openLoopCurve.weights,
    };
  }
  const pts = sk.pathPoints3D!.map((p) => mapPt([p[0], p[1], p[2]]));
  return { controlPoints: pts };
}

function ensurePolynomialWeights(weights: readonly number[] | undefined, label: string): void {
  if (!weights) return;
  if (weights.some((w) => !Number.isFinite(w) || Math.abs(w - 1) > 1e-9)) {
    throw new Error(`${label} requires polynomial (unit-weight) control points`);
  }
}

function validateDistinctEndpoints(pts: readonly Point3[], label: string): void {
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new Error(`${label} coordinates must be finite`);
    }
  }
  if (pts.length < 3) {
    throw new Error(`${label} requires at least 3 finite 3D control points (got ${pts.length})`);
  }
}

/**
 * Parses a single `loft` seam guide (`guide=[[x,y,z], ...]` or `guide=<pathSketchId>`).
 * Returns `'skip'` when referencing a sketch that already failed upstream.
 */
export function parseLoftGuideOption(
  raw: string,
  env: Readonly<Record<string, number>>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
  refPlane: DocPlane,
  refYAxis: readonly [number, number, number],
  sectionCount: number,
  worldCoords = false,
): LoftNodeGuide | 'skip' {
  const data = resolveGuideCurveData(raw, env, sketches, failedSketches, refPlane, refYAxis, 'loft guide', worldCoords);
  if (data === 'skip') return 'skip';
  const pts = data.controlPoints;
  validateDistinctEndpoints(pts, 'loft guide');
  if (!worldCoords) ensurePolynomialWeights(data.weights, 'loft guide');

  if (data.degree !== undefined && data.knots !== undefined) {
    const hasNonUnitWeights = data.weights?.some((w) => Math.abs(w - 1) > 1e-9) ?? false;
    if (!hasNonUnitWeights && sectionCount === 2 && pts.length === 3 && data.degree === 2 && isStandardBezierKnots(data.knots, 2)) {
      return { kind: 'quadratic-bezier', controlPoints: [pts[0], pts[1], pts[2]] };
    }
    if (!hasNonUnitWeights && sectionCount === 2 && pts.length === 4 && data.degree === 3 && isStandardBezierKnots(data.knots, 3)) {
      return { kind: 'cubic-bezier', controlPoints: [pts[0], pts[1], pts[2], pts[3]] };
    }
    return {
      kind: 'nurbs',
      degree: data.degree,
      knots: data.knots,
      controlPoints: pts,
      ...(hasNonUnitWeights && data.weights ? { weights: data.weights } : {}),
    } as LoftNodeGuide;
  }

  if (sectionCount === 2 && pts.length === 3) {
    return { kind: 'quadratic-bezier', controlPoints: [pts[0], pts[1], pts[2]] };
  }
  if (sectionCount === 2 && pts.length === 4) {
    return { kind: 'cubic-bezier', controlPoints: [pts[0], pts[1], pts[2], pts[3]] };
  }
  const degree = Math.min(3, pts.length - 1);
  return {
    kind: 'nurbs',
    degree,
    knots: clampedUniformKnots(pts.length, degree),
    controlPoints: pts,
  };
}

/**
 * Parses multi-guide `loft` rails (`guides=[[[x,y,z], ...], ...]` or `guides=[<p1>, <p2>, ...]`).
 * Returns `'skip'` when referencing a sketch that already failed upstream.
 */
export function parseLoftGuidesOption(
  raw: string,
  env: Readonly<Record<string, number>>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
  refPlane: DocPlane,
  refYAxis: readonly [number, number, number],
  worldCoords = false,
  allowGeneralTwoGuides = false,
): LoftNodeGuides | 'skip' {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`loft guides expected [[[x,y,z], ...], ...] or [<p1>, <p2>, ...], got "${raw}"`);
  }
  const entries = splitTopLevelCommas(trimmed.slice(1, -1));
  if (entries.length < 2) {
    throw new Error(`loft guides requires at least 2 guide curves (got ${entries.length})`);
  }
  const twoGuideMode = entries.length === 2 && !allowGeneralTwoGuides;
  const curves: LoftNodeGuides[number][] = [];
  for (let i = 0; i < entries.length; i++) {
    const label = `loft guide ${i + 1}`;
    const data = resolveGuideCurveData(entries[i], env, sketches, failedSketches, refPlane, refYAxis, label, worldCoords);
    if (data === 'skip') return 'skip';
    const pts = data.controlPoints;
    validateDistinctEndpoints(pts, label);
    if (twoGuideMode) {
      ensurePolynomialWeights(data.weights, label);
      if (pts.length !== 3) {
        throw new Error(`${label}: two-guide ruled loft requires exactly 3 control points (quadratic-bezier), got ${pts.length}`);
      }
      curves.push({ kind: 'quadratic-bezier', controlPoints: [pts[0], pts[1], pts[2]] });
      continue;
    }
    if (data.degree !== undefined && data.knots !== undefined) {
      const hasNonUnitWeights = data.weights?.some((w) => Math.abs(w - 1) > 1e-9) ?? false;
      if (!hasNonUnitWeights && pts.length === 3 && data.degree === 2 && isStandardBezierKnots(data.knots, 2)) {
        curves.push({ kind: 'quadratic-bezier', controlPoints: [pts[0], pts[1], pts[2]] });
      } else if (!hasNonUnitWeights && pts.length === 4 && data.degree === 3 && isStandardBezierKnots(data.knots, 3)) {
        curves.push({ kind: 'cubic-bezier', controlPoints: [pts[0], pts[1], pts[2], pts[3]] });
      } else {
        curves.push({
          kind: 'nurbs',
          degree: data.degree,
          knots: data.knots,
          controlPoints: pts,
          ...(hasNonUnitWeights && data.weights ? { weights: data.weights } : {}),
        });
      }
      continue;
    }
    if (pts.length === 3) {
      curves.push({ kind: 'quadratic-bezier', controlPoints: [pts[0], pts[1], pts[2]] });
    } else if (pts.length === 4) {
      curves.push({ kind: 'cubic-bezier', controlPoints: [pts[0], pts[1], pts[2], pts[3]] });
    } else {
      const degree = Math.min(3, pts.length - 1);
      curves.push({
        kind: 'nurbs',
        degree,
        knots: clampedUniformKnots(pts.length, degree),
        controlPoints: pts,
      });
    }
  }
  return curves;
}

/**
 * Validates and evaluates `twist` (degrees) and `scale` (positive factor) for `sweep`.
 */
export function parseSweepSectionLaw(
  twistRaw: string | undefined,
  scaleRaw: string | undefined,
  env: Readonly<Record<string, number>>,
): { twist: number; scale: number } | undefined {
  if (twistRaw === undefined && scaleRaw === undefined) return undefined;
  const twist = twistRaw !== undefined ? evalAngleExpr(twistRaw, env, 'sweep twist') : 0;
  const scale = scaleRaw !== undefined ? evalScalarExpr(scaleRaw, env, 'sweep scale') : 1;
  if (!Number.isFinite(twist) || Math.abs(twist) > 180) {
    throw new Error(`sweep twist must be a finite angle in [-180..180] degrees, got "${twistRaw}"`);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`sweep scale must be a positive finite factor (> 0), got "${scaleRaw}"`);
  }
  return { twist, scale };
}

/**
 * Elevates a single-span 2-point degree-1 line path to an exact collinear degree-3 cubic NURBS rail
 * so `openRmfSweep` can apply `sectionLaw` (`twist`/`scale`) on straight paths.
 */
export function elevateStraightPathForSectionLaw(path: SweepCurvePath): SweepCurvePath {
  if (path.degree !== 1 || path.controlPoints.length !== 2) return path;
  const [p0, p1] = path.controlPoints;
  const q1: Point3 = [
    p0[0] + (p1[0] - p0[0]) / 3,
    p0[1] + (p1[1] - p0[1]) / 3,
    p0[2] + (p1[2] - p0[2]) / 3,
  ];
  const q2: Point3 = [
    p0[0] + ((p1[0] - p0[0]) * 2) / 3,
    p0[1] + ((p1[1] - p0[1]) * 2) / 3,
    p0[2] + ((p1[2] - p0[2]) * 2) / 3,
  ];
  return {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[p0[0], p0[1], p0[2]], q1, q2, [p1[0], p1[1], p1[2]]],
    weights: [1, 1, 1, 1],
  };
}

export interface ParallelLoftFrameInfo {
  readonly refPlane: DocPlane;
  readonly refN: [number, number, number];
  readonly refX: [number, number, number];
  readonly refYAxis: [number, number, number];
  readonly isTilted: boolean;
  readonly useGeneralCPlaneFrame: boolean;
  readonly canUseParallelLoft: boolean;
}

/**
 * Classifies loft section planes so parallel construction-plane lofts (`offset_plane`,
 * `plane_along_path`, twisted parallel cplanes #5955) project into a shared reference frame
 * while non-parallel 3D lofts (#5917/#5989) route to direct 3D-sketch lofting.
 */
export function classifyParallelLoftFrame(records: readonly SketchRecord[]): ParallelLoftFrameInfo {
  const planeName = records[0].planeName;
  const baseRot = records[0].rot;
  const baseTilt = records[0].tilt;
  const refPlane = records[0].plane;
  const refN = normalize3(refPlane.normal);
  const refX = normalize3(refPlane.xAxis);
  const refYAxis = cross3(refN, refX);
  const isTilted =
    Math.abs(baseTilt) > 1e-6 ||
    Math.abs(baseRot[0]) > 1e-6 ||
    Math.abs(baseRot[1]) > 1e-6 ||
    Math.abs(baseRot[2]) > 1e-6;
  const hasCPlane = records.some((r) => {
    if (r.planeRef !== undefined) return true;
    const expected = buildSketchPlane(r.planeName, r.origin, r.rot, r.tilt);
    return (
      Math.abs(dot3(normalize3(r.plane.normal), normalize3(expected.normal)) - 1) > 1e-4 ||
      Math.abs(dot3(normalize3(r.plane.xAxis), normalize3(expected.xAxis)) - 1) > 1e-4
    );
  });
  if (hasCPlane) {
    const allParallel = records.every((r) => Math.abs(dot3(normalize3(r.plane.normal), refN)) >= 1 - 1e-4);
    const datumPlane = planeFor(planeName);
    const isStandardDatumCPlane =
      Math.abs(dot3(refN, datumPlane.normal) - 1) <= 1e-4 &&
      Math.abs(dot3(refX, datumPlane.xAxis) - 1) <= 1e-4 &&
      records.every((r) => {
        const rn = normalize3(r.plane.normal);
        const rx = normalize3(r.plane.xAxis);
        return Math.abs(dot3(rn, refN) - 1) <= 1e-4 && Math.abs(dot3(rx, refX) - 1) <= 1e-4;
      });
    return {
      refPlane,
      refN,
      refX,
      refYAxis,
      isTilted,
      useGeneralCPlaneFrame: !isStandardDatumCPlane,
      canUseParallelLoft: allParallel,
    };
  }
  const sameDatumOrientation = records.every((rec) =>
    rec.planeName === planeName &&
    Math.abs(rec.tilt - baseTilt) <= 1e-5 &&
    Math.abs(rec.rot[0] - baseRot[0]) <= 1e-5 &&
    Math.abs(rec.rot[1] - baseRot[1]) <= 1e-5 &&
    Math.abs(rec.rot[2] - baseRot[2]) <= 1e-5 &&
    dot3(rec.plane.normal, refPlane.normal) >= 1 - 1e-5 &&
    dot3(rec.plane.xAxis, refPlane.xAxis) >= 1 - 1e-5,
  );
  return {
    refPlane,
    refN,
    refX,
    refYAxis,
    isTilted,
    useGeneralCPlaneFrame: false,
    canUseParallelLoft: sameDatumOrientation,
  };
}

export function projectParallelLoftSection(
  rec: SketchRecord,
  planeName: 'xy' | 'xz' | 'yz',
  frame: ParallelLoftFrameInfo,
): { dx: number; dy: number; zHeight: number; basis2D?: readonly [number, number, number, number] } {
  const orig = rec.plane.origin;
  if (frame.useGeneralCPlaneFrame) {
    const rel: [number, number, number] = [
      orig[0] - frame.refPlane.origin[0],
      orig[1] - frame.refPlane.origin[1],
      orig[2] - frame.refPlane.origin[2],
    ];
    const secN = normalize3(rec.plane.normal);
    const secX = normalize3(rec.plane.xAxis);
    const secY = cross3(secN, secX);
    const m00 = dot3(secX, frame.refX);
    const m01 = dot3(secY, frame.refX);
    const m10 = dot3(secX, frame.refYAxis);
    const m11 = dot3(secY, frame.refYAxis);
    const basis2D: readonly [number, number, number, number] | undefined =
      Math.abs(m00 - 1) > 1e-6 || Math.abs(m01) > 1e-6 || Math.abs(m10) > 1e-6 || Math.abs(m11 - 1) > 1e-6
        ? [m00, m01, m10, m11]
        : undefined;
    return { dx: dot3(rel, frame.refX), dy: dot3(rel, frame.refYAxis), zHeight: dot3(rel, frame.refN), basis2D };
  }
  if (frame.isTilted) {
    return { dx: dot3(orig, frame.refX), dy: dot3(orig, frame.refYAxis), zHeight: dot3(orig, frame.refN) };
  }
  if (planeName === 'xy') return { dx: orig[0], dy: orig[1], zHeight: orig[2] };
  if (planeName === 'xz') return { dx: orig[0], dy: orig[2], zHeight: -orig[1] };
  return { dx: orig[1], dy: orig[2], zHeight: orig[0] };
}

export function parseLoftContinuityOption(
  raw: string | undefined,
  keyName: 'start_continuity' | 'end_continuity',
): 'free' | 'normal-to-profile' | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.replace(/^["']|["']$/g, '').trim().toLowerCase().replace(/_/g, '-');
  if (norm === 'free' || norm === 'g0') return 'free';
  if (norm === 'normal-to-profile' || norm === 'g1') return 'normal-to-profile';
  if (norm === 'g2' || norm === 'curvature-to-face' || norm === 'tangent-to-face') {
    throw new Error(`loft ${keyName}="${raw}" requires an adjacent face reference (brep + faceName), which is not yet supported in BaroCAD loft syntax; use free (g0) | normal-to-profile (g1)`);
  }
  if (norm === 'direction-vector') {
    throw new Error(`loft ${keyName}="${raw}" requires a direction vector, which is not yet supported in BaroCAD loft syntax; use free (g0) | normal-to-profile (g1)`);
  }
  throw new Error(`Invalid loft ${keyName} "${raw}" (expected free | g0 | normal-to-profile | g1)`);
}
