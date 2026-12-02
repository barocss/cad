// Parametric (x(t), y(t)) and explicit (y = f(x)) Equation Curve evaluation and exact clamped cubic B-spline builder (#1325).
import { evalSafeExpressionAst, parseSafeExpression, SAFE_EXPR_LIMITS, safeExpressionParameters, renameSafeExpressionIdentifier, type SafeExprAst } from '../core/safe-expression.js';
import { curveDomain, validateCurve } from '../core/math.js';
import type { Curve, Point } from '../types.js';
import {
  evaluateNurbs2,
  interpolateCubicClamped2D,
  splitNurbs2ToMaxPoles,
  type XY2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';

export type EquationCurveRangeUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft' | 'deg' | 'rad';
export type EquationCurveCloseMode = 'none' | 'chord' | 'x-axis' | 'y-axis';

export interface EquationCurveNumericInput {
  readonly mode: 'parametric' | 'explicit';
  readonly xExpr?: string;
  readonly yExpr: string;
  readonly tMin?: number;
  readonly tMax?: number;
  readonly xMin?: number;
  readonly xMax?: number;
  readonly rangeUnit?: EquationCurveRangeUnit;
  readonly samples?: number;
  readonly close?: EquationCurveCloseMode;
}

export type EquationCurveProfileSegment =
  | {
      readonly kind: 'nurbs';
      readonly start: [number, number];
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly [number, number][];
      readonly weights: readonly number[];
    }
  | {
      readonly kind: 'line';
      readonly start: [number, number];
    };

export interface EquationCurveResult {
  readonly curve2: {
    readonly degree: number;
    readonly knots: readonly number[];
    readonly controlPoints: readonly [number, number][];
    readonly weights: readonly number[];
  };
  readonly segments: readonly EquationCurveProfileSegment[];
  readonly sampledPoints: readonly [number, number][];
  readonly start: [number, number];
  readonly end: [number, number];
  readonly naturallyClosed: boolean;
  readonly closedProfile: boolean;
  readonly bounds: { readonly min: [number, number]; readonly max: [number, number] };
}

export type EquationCurveEvalOutcome =
  | { readonly ok: true; readonly result: EquationCurveResult }
  | { readonly ok: false; readonly error: string };

export const EQUATION_CURVE_RANGE_UNITS: Readonly<Record<EquationCurveRangeUnit, number>> = Object.freeze({
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
  rad: 1,
  deg: Math.PI / 180,
});

const EXPLICIT_LENGTH_UNITS = new Set<EquationCurveRangeUnit>(['mm', 'cm', 'm', 'in', 'ft']);
const EXPR_OPTS = {
  maxLength: SAFE_EXPR_LIMITS.maxLength,
  maxTokens: SAFE_EXPR_LIMITS.maxTokens,
  maxDepth: SAFE_EXPR_LIMITS.maxDepth,
} as const;
const MAX_COORD_MM = 10000;
const MIN_LENGTH_MM = 1e-4;
const DEFAULT_MAX_WALL_POLES = 12;

export function equationVariableName(mode: 'parametric' | 'explicit'): 't' | 'x' {
  return mode === 'parametric' ? 't' : 'x';
}

export function equationCurveRangeUnitFactor(
  mode: 'parametric' | 'explicit',
  unit: EquationCurveRangeUnit | undefined,
): number | null {
  if (unit === undefined) return 1;
  if (!Object.hasOwn(EQUATION_CURVE_RANGE_UNITS, unit)) return null;
  if (mode === 'explicit' && !EXPLICIT_LENGTH_UNITS.has(unit)) return null;
  return EQUATION_CURVE_RANGE_UNITS[unit];
}

export function equationCurveParameters(
  def: { readonly mode: 'parametric' | 'explicit'; readonly xExpr?: string; readonly yExpr: string },
  knownParameters?: Readonly<Record<string, number>>,
): string[] {
  const bound = new Set<string>([equationVariableName(def.mode)]);
  const seen = new Set<string>();
  const out: string[] = [];
  const collect = (expr: string | undefined) => {
    if (!expr) return;
    for (const id of safeExpressionParameters(expr, { ...EXPR_OPTS, boundVariables: bound, knownParameters })) {
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
  };
  if (def.mode === 'parametric') collect(def.xExpr);
  collect(def.yExpr);
  return out;
}

export function renameEquationCurveFormula(
  expr: string,
  mode: 'parametric' | 'explicit',
  from: string,
  to: string | number,
): string {
  const bound = new Set<string>([equationVariableName(mode)]);
  return renameSafeExpressionIdentifier(expr, from, to, { ...EXPR_OPTS, boundVariables: bound });
}

function evalAtU(
  astX: SafeExprAst | null,
  astY: SafeExprAst,
  variable: 't' | 'x',
  u: number,
  params: Readonly<Record<string, number>>,
): { ok: true; point: [number, number] } | { ok: false; error: string } {
  const scope: Record<string, number> = { ...params, [variable]: u };
  let x = u;
  if (astX) {
    const rx = evaluateSafeAstDirect(astX, scope);
    if (!rx.ok) return rx;
    x = rx.value;
  }
  const ry = evaluateSafeAstDirect(astY, scope);
  if (!ry.ok) return ry;
  const y = ry.value;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_COORD_MM || Math.abs(y) > MAX_COORD_MM) {
    return { ok: false, error: `Curve leaves ±${MAX_COORD_MM} mm modeling bounds (${x}, ${y})` };
  }
  return { ok: true, point: [x, y] };
}

function evaluateSafeAstDirect(ast: SafeExprAst, scope: Readonly<Record<string, number>>) {
  return evalSafeExpressionAst(ast, scope);
}

function secondOrderTangent(q0: XY2, q1: XY2, q2: XY2, dt01: number, dt12: number): [number, number] {
  const dx = q1[0] - q0[0];
  const dy = q1[1] - q0[1];
  const d01 = Math.hypot(dx, dy);
  const d02 = Math.hypot(q2[0] - q0[0], q2[1] - q0[1]);
  if (!(dt01 > 0 && dt12 > 0 && d01 > 1e-12 && d02 > 1e-12)) {
    const denom = Math.max(dt01, 1e-12);
    return [dx / denom, dy / denom];
  }
  const h1 = dt01;
  const h2 = dt12;
  const c0 = -(2 * h1 + h2) / (h1 * (h1 + h2));
  const c1 = (h1 + h2) / (h1 * h2);
  const c2 = -h1 / (h2 * (h1 + h2));
  return [c0 * q0[0] + c1 * q1[0] + c2 * q2[0], c0 * q0[1] + c1 * q1[1] + c2 * q2[1]];
}

function oneSidedRightTangent(qm2: XY2, qm1: XY2, qm: XY2, dtm2: number, dtm1: number): [number, number] {
  const rev = secondOrderTangent(qm, qm1, qm2, dtm1, dtm2);
  return [-rev[0], -rev[1]];
}

/** Validate and evaluate an Equation Curve definition into an exact clamped cubic B-spline and bounded profile segments. */
export function evaluateEquationCurve(
  input: EquationCurveNumericInput,
  parameters: Readonly<Record<string, number>> = {},
): EquationCurveEvalOutcome {
  if (!input || (input.mode !== 'parametric' && input.mode !== 'explicit')) {
    return { ok: false, error: 'Equation curve mode must be "parametric" or "explicit".' };
  }
  const factor = equationCurveRangeUnitFactor(input.mode, input.rangeUnit);
  if (factor === null) {
    return {
      ok: false,
      error: input.mode === 'explicit'
        ? `Explicit equation curve rangeUnit must be mm, cm, m, in, or ft (got ${String(input.rangeUnit)}).`
        : `Unsupported equation curve rangeUnit ${String(input.rangeUnit)}.`,
    };
  }

  const rawMin = input.mode === 'parametric' ? input.tMin : input.xMin;
  const rawMax = input.mode === 'parametric' ? input.tMax : input.xMax;
  if (typeof rawMin !== 'number' || !Number.isFinite(rawMin) || typeof rawMax !== 'number' || !Number.isFinite(rawMax)) {
    const label = input.mode === 'parametric' ? 'tMin and tMax' : 'xMin and xMax';
    return { ok: false, error: `Equation curve requires finite ${label}.` };
  }
  const u0 = rawMin * factor;
  const u1 = rawMax * factor;
  if (!(Number.isFinite(u0) && Number.isFinite(u1) && u1 > u0)) {
    const label = input.mode === 'parametric' ? 'tMax > tMin' : 'xMax > xMin';
    return { ok: false, error: `Equation curve requires ${label}.` };
  }

  if (typeof input.yExpr !== 'string' || !input.yExpr.trim()) {
    return { ok: false, error: 'Equation curve y expression is required.' };
  }
  const astY = parseSafeExpression(input.yExpr, EXPR_OPTS)?.ast ?? null;
  if (!astY) return { ok: false, error: 'Invalid y(t) / f(x) expression syntax.' };

  let astX: SafeExprAst | null = null;
  if (input.mode === 'parametric') {
    if (typeof input.xExpr !== 'string' || !input.xExpr.trim()) {
      return { ok: false, error: 'Parametric equation curve requires x(t) expression.' };
    }
    astX = parseSafeExpression(input.xExpr, EXPR_OPTS)?.ast ?? null;
    if (!astX) return { ok: false, error: 'Invalid x(t) expression syntax.' };
  }

  const closeMode: EquationCurveCloseMode = input.close ?? 'none';
  if (closeMode !== 'none' && closeMode !== 'chord' && closeMode !== 'x-axis' && closeMode !== 'y-axis') {
    return { ok: false, error: `Invalid close mode ${String(closeMode)}.` };
  }

  if (input.samples !== undefined && (!Number.isInteger(input.samples) || input.samples < 4 || input.samples > 64)) {
    return { ok: false, error: 'Equation curve samples must be an integer between 4 and 64.' };
  }

  const varName = equationVariableName(input.mode);
  // 1. Dense pre-probe (129 points) for validation, arc length, and adaptive turning measure.
  const PROBE = 128;
  const probeU = new Array<number>(PROBE + 1);
  const probeP = new Array<[number, number]>(PROBE + 1);
  const arcS = new Array<number>(PROBE + 1);
  arcS[0] = 0;

  for (let k = 0; k <= PROBE; k++) {
    const u = k === PROBE ? u1 : u0 + ((u1 - u0) * k) / PROBE;
    probeU[k] = u;
    const ev = evalAtU(astX, astY, varName, u, parameters);
    if (!ev.ok) return ev;
    probeP[k] = ev.point;
    if (k > 0) {
      arcS[k] = arcS[k - 1] + Math.hypot(probeP[k][0] - probeP[k - 1][0], probeP[k][1] - probeP[k - 1][1]);
    }
  }
  const totalLen = arcS[PROBE];
  if (!(totalLen > MIN_LENGTH_MM)) {
    return { ok: false, error: 'Equation curve has zero length; check expressions and variable range.' };
  }

  // Estimate total turning angle to pick sample count when not explicitly specified.
  let totalTurn = 0;
  let prevDir: [number, number] | null = null;
  for (let k = 1; k <= PROBE; k++) {
    const dx = probeP[k][0] - probeP[k - 1][0];
    const dy = probeP[k][1] - probeP[k - 1][1];
    const l = Math.hypot(dx, dy);
    if (l <= 1e-12) continue;
    const dir: [number, number] = [dx / l, dy / l];
    if (prevDir) {
      const c = Math.max(-1, Math.min(1, prevDir[0] * dir[0] + prevDir[1] * dir[1]));
      totalTurn += Math.acos(c);
    }
    prevDir = dir;
  }

  const targetN = input.samples
    ? Math.min(60, Math.max(4, input.samples))
    : Math.min(48, Math.max(12, Math.ceil(totalTurn / (Math.PI / 10)) + 10));

  // 2. Resample uniformly in cumulative arc-length along the probe (exact endpoints kept) so
  // steep slopes (sqrt near leading edge) and cusps (cycloid zero-speed ends) distribute cleanly.
  const fitPoints: [number, number][] = [probeP[0]];
  const fitUs: number[] = [u0];
  let probeIdx = 1;
  for (let i = 1; i < targetN - 1; i++) {
    const targetS = (totalLen * i) / (targetN - 1);
    while (probeIdx < PROBE && arcS[probeIdx] < targetS) probeIdx++;
    const s0 = arcS[probeIdx - 1];
    const s1 = arcS[probeIdx];
    const frac = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    const u = probeU[probeIdx - 1] + (probeU[probeIdx] - probeU[probeIdx - 1]) * frac;
    const ev = evalAtU(astX, astY, varName, u, parameters);
    if (!ev.ok) return ev;
    // Skip duplicate consecutive points on constant plateaus.
    const prev = fitPoints[fitPoints.length - 1];
    if (Math.hypot(ev.point[0] - prev[0], ev.point[1] - prev[1]) > 1e-9) {
      fitPoints.push(ev.point);
      fitUs.push(u);
    }
  }
  fitPoints.push(probeP[PROBE]);
  fitUs.push(u1);

  // Deduplicate adjacent near-zero chords before interpolation.
  const deduped: [number, number][] = [fitPoints[0]];
  for (let i = 1; i < fitPoints.length - 1; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(fitPoints[i][0] - prev[0], fitPoints[i][1] - prev[1]) > 1e-7) {
      deduped.push(fitPoints[i]);
    }
  }
  if (fitPoints.length > 1) deduped.push(fitPoints[fitPoints.length - 1]);

  if (deduped.length < 2) {
    return { ok: false, error: 'Equation curve has insufficient distinct points.' };
  }
  while (deduped.length < 4) {
    // Subdivide spans on [u0, u1] so cubic B-spline interpolation has at least 4 distinct samples.
    const extra: [number, number][] = [];
    const midCount = 4;
    for (let k = 0; k <= midCount; k++) {
      const u = k === midCount ? u1 : u0 + ((u1 - u0) * k) / midCount;
      const ev = evalAtU(astX, astY, varName, u, parameters);
      if (!ev.ok) return ev;
      if (!extra.length || Math.hypot(ev.point[0] - extra[extra.length - 1][0], ev.point[1] - extra[extra.length - 1][1]) > 1e-7 || k === midCount) {
        extra.push(ev.point);
      }
    }
    deduped.splice(0, deduped.length, ...extra);
    if (deduped.length < 4) {
      // Degenerate linear repeat fallback: evenly space chord points.
      const a = deduped[0];
      const b = deduped[deduped.length - 1];
      deduped.splice(0, deduped.length,
        a,
        [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3],
        [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3],
        b,
      );
      break;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of deduped) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const scale = Math.max(1, Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY), totalLen);
  const closureTol = Math.max(1e-5, 1e-6 * scale);
  const endDist = Math.hypot(
    deduped[deduped.length - 1][0] - deduped[0][0],
    deduped[deduped.length - 1][1] - deduped[0][1],
  );
  const naturallyClosed = endDist <= closureTol;
  if (naturallyClosed) {
    deduped[deduped.length - 1] = [deduped[0][0], deduped[0][1]];
  }

  // Chord-length parameterization.
  const chords = new Array<number>(deduped.length).fill(0);
  for (let i = 1; i < deduped.length; i++) {
    chords[i] = chords[i - 1] + Math.hypot(deduped[i][0] - deduped[i - 1][0], deduped[i][1] - deduped[i - 1][1]);
  }
  const chordSum = chords[chords.length - 1];
  if (!(chordSum > MIN_LENGTH_MM)) {
    return { ok: false, error: 'Equation curve chord length is below tolerance.' };
  }
  const params = chords.map((s, i) => (i === chords.length - 1 ? 1 : s / chordSum));

  let d0: [number, number];
  let d1: [number, number];
  if (naturallyClosed && deduped.length >= 4) {
    // Periodic tangent estimate across closure seam for smooth C1 closure.
    const prev = deduped[deduped.length - 2];
    const next = deduped[1];
    const dtPrev = 1 - params[params.length - 2];
    const dtNext = params[1];
    const tx = (next[0] - prev[0]) / Math.max(dtPrev + dtNext, 1e-12);
    const ty = (next[1] - prev[1]) / Math.max(dtPrev + dtNext, 1e-12);
    d0 = [tx, ty];
    d1 = [tx, ty];
  } else {
    d0 = secondOrderTangent(deduped[0], deduped[1], deduped[2], params[1] - params[0], params[2] - params[1]);
    const last = deduped.length - 1;
    d1 = oneSidedRightTangent(deduped[last - 2], deduped[last - 1], deduped[last], params[last - 1] - params[last - 2], params[last] - params[last - 1]);
  }

  // Guard stationary zero tangent (keep non-zero unit chord direction times chordSum).
  if (Math.hypot(d0[0], d0[1]) <= 1e-9) {
    const dt = Math.max(params[1], 1e-12);
    d0 = [(deduped[1][0] - deduped[0][0]) / dt, (deduped[1][1] - deduped[0][1]) / dt];
  }
  if (Math.hypot(d1[0], d1[1]) <= 1e-9) {
    const last = deduped.length - 1;
    const dt = Math.max(1 - params[last - 1], 1e-12);
    d1 = [(deduped[last][0] - deduped[last - 1][0]) / dt, (deduped[last][1] - deduped[last - 1][1]) / dt];
  }

  const curve2 = interpolateCubicClamped2D(deduped, params, d0, d1);
  // Validate every control point stays within ±10000 mm.
  for (const [cx, cy] of curve2.controlPoints) {
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || Math.abs(cx) > MAX_COORD_MM || Math.abs(cy) > MAX_COORD_MM) {
      return { ok: false, error: `Fitted B-spline poles exceed ±${MAX_COORD_MM} mm modeling bounds.` };
    }
  }

  const chunks = splitNurbs2ToMaxPoles(curve2, DEFAULT_MAX_WALL_POLES, naturallyClosed ? 2 : 1);
  const start: [number, number] = [chunks[0].controlPoints[0][0], chunks[0].controlPoints[0][1]];
  const lastChunk = chunks[chunks.length - 1];
  const end: [number, number] = naturallyClosed
    ? [start[0], start[1]]
    : [lastChunk.controlPoints[lastChunk.controlPoints.length - 1][0], lastChunk.controlPoints[lastChunk.controlPoints.length - 1][1]];

  const segments: EquationCurveProfileSegment[] = chunks.map(ch => ({
    kind: 'nurbs',
    start: [ch.controlPoints[0][0], ch.controlPoints[0][1]],
    degree: ch.degree,
    knots: ch.knots,
    controlPoints: ch.controlPoints,
    weights: ch.weights,
  }));

  let closedProfile = naturallyClosed;
  if (!naturallyClosed && closeMode !== 'none') {
    const ptTol = Math.max(1e-5, 1e-7 * scale);
    const addCorner = (p: [number, number]) => {
      const prev = segments[segments.length - 1]?.start;
      // Push line only when distinct from closing start endpoint and from preceding point.
      if (Math.hypot(p[0] - start[0], p[1] - start[1]) <= ptTol) return;
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > ptTol || segments[segments.length - 1].kind === 'nurbs') {
        segments.push({ kind: 'line', start: p });
      }
    };
    if (closeMode === 'chord') {
      segments.push({ kind: 'line', start: end });
      closedProfile = true;
    } else if (closeMode === 'x-axis') {
      segments.push({ kind: 'line', start: end });
      if (Math.abs(end[1]) > ptTol) addCorner([end[0], 0]);
      if (Math.abs(start[1]) > ptTol) addCorner([start[0], 0]);
      closedProfile = true;
    } else if (closeMode === 'y-axis') {
      segments.push({ kind: 'line', start: end });
      if (Math.abs(end[0]) > ptTol) addCorner([0, end[1]]);
      if (Math.abs(start[0]) > ptTol) addCorner([0, start[1]]);
      closedProfile = true;
    }
  }

  // Sample spline uniformly for viewport/snap/bounds preview.
  const [dom0, dom1] = [curve2.knots[curve2.degree], curve2.knots[curve2.controlPoints.length]];
  const sampleCount = Math.max(32, Math.min(96, curve2.controlPoints.length * 3));
  const sampledPoints: [number, number][] = [];
  for (let k = 0; k <= sampleCount; k++) {
    const u = k === sampleCount ? dom1 : dom0 + ((dom1 - dom0) * k) / sampleCount;
    const p = evaluateNurbs2(curve2, u);
    sampledPoints.push(p);
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }

  return {
    ok: true,
    result: {
      curve2,
      segments,
      sampledPoints,
      start,
      end,
      naturallyClosed,
      closedProfile,
      bounds: { min: [minX, minY], max: [maxX, maxY] },
    },
  };
}

/** Lift a 2D Equation Curve B-spline into a validated 3D NURBS Curve (default XY plane at z = 0). */
export function equationCurveToNurbs3D(
  input: EquationCurveNumericInput,
  parameters: Readonly<Record<string, number>> = {},
  id = 'equation_curve',
  mapPoint: (p: readonly [number, number]) => Point = ([x, y]) => [x, y, 0],
): Curve {
  const evaluated = evaluateEquationCurve(input, parameters);
  if (!evaluated.ok) throw new Error(evaluated.error);
  const { curve2 } = evaluated.result;
  const curve: Curve = {
    kind: 'curve',
    id,
    degree: curve2.degree,
    knots: [...curve2.knots],
    controlPoints: curve2.controlPoints.map(p => mapPoint(p)),
    weights: [...curve2.weights],
  };
  validateCurve(curve);
  const [a, b] = curveDomain(curve);
  void a;
  void b;
  return curve;
}
