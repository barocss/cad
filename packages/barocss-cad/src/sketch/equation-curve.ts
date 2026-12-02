// Parametric (x(t), y(t)) and explicit (y = f(x)) Equation Curve evaluation and clamped cubic B-spline builder (#1325, #1371).
import { evalSafeExpressionAst, parseSafeExpression, SAFE_EXPR_LIMITS, safeExpressionParameters, renameSafeExpressionIdentifier, type SafeExprAst } from '../core/safe-expression.js';
import { curveDomain, validateCurve } from '../core/math.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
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
  | {
      readonly ok: false;
      readonly error: string;
      readonly code?: 'EQUATION_CURVE_ACCURACY';
      readonly diagnostic?: KernelDiagnostic;
    };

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
const MIN_SAMPLES = 4;
const MAX_SAMPLES = 64;
// Clamped cubic interpolation emits `samples + 2` control points; validateCurve requires <= 64 poles.
const MAX_INTERP_POINTS = 62;
// Prime interval counts coprime to each other and to 4..64 so periodic waveforms do not resonate with probes.
const PROBE_INTERVALS = 509;
const VERIFY_INTERVALS = 521;
const VERIFY_SUBSTEPS = 16;
// 5-point Gauss-Legendre nodes mapped onto (0, 1); irrational nodes catch harmonic aliasing inside any fitted span.
const GL5_UNIT = [
  0.046910077030668004,
  0.23076534494715845,
  0.5,
  0.7692346550528415,
  0.9530899229693319,
] as const;

type FormulaPoint = { readonly u: number; readonly point: [number, number] };
type FormulaEval = (u: number) => { ok: true; point: [number, number] } | { ok: false; error: string };
type ParamMode = 'u' | 'chord' | 'centripetal';

interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface CandidateFit {
  readonly curve2: {
    readonly degree: number;
    readonly knots: number[];
    readonly controlPoints: [number, number][];
    readonly weights: number[];
  };
  readonly deduped: [number, number][];
  readonly dedupedUs: number[];
  readonly params: number[];
  readonly naturallyClosed: boolean;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly scale: number;
  readonly sampleCount: number;
}

interface VerifiedCandidate {
  readonly fit: CandidateFit;
  readonly maxDev: number;
  readonly tolMM: number;
  readonly worstPoint: [number, number] | null;
}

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

function extendBounds(b: Bounds2D, p: readonly [number, number]): void {
  if (p[0] < b.minX) b.minX = p[0];
  if (p[1] < b.minY) b.minY = p[1];
  if (p[0] > b.maxX) b.maxX = p[0];
  if (p[1] > b.maxY) b.maxY = p[1];
}

function computeAccuracyTolerance(b: Bounds2D): number {
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  const extent = Math.max(spanX, spanY);
  const minorExtent = Math.min(spanX, spanY);
  const linearBound = Math.max(1e-5, Math.min(0.05, 2e-3 * extent), 5e-4 * extent);
  return minorExtent > 1e-4
    ? Math.min(linearBound, Math.max(1e-5, 0.05 * minorExtent))
    : linearBound;
}

function pointToSegDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return (px - qx) ** 2 + (py - qy) ** 2;
}

function uniformUs(u0: number, u1: number, count: number): number[] {
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    out[i] = i === count - 1 ? u1 : u0 + ((u1 - u0) * i) / (count - 1);
  }
  return out;
}

function arcLengthUs(probeU: readonly number[], arcS: readonly number[], totalLen: number, count: number): number[] {
  const out: number[] = [probeU[0]];
  let probeIdx = 1;
  const lastProbe = probeU.length - 1;
  for (let i = 1; i < count - 1; i++) {
    const targetS = (totalLen * i) / (count - 1);
    while (probeIdx < lastProbe && arcS[probeIdx] < targetS) probeIdx++;
    const s0 = arcS[probeIdx - 1];
    const s1 = arcS[probeIdx];
    const frac = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    const u = probeU[probeIdx - 1] + (probeU[probeIdx] - probeU[probeIdx - 1]) * frac;
    if (u > out[out.length - 1]) out.push(u);
  }
  out.push(probeU[lastProbe]);
  return out;
}

function sampleDenseGrid(
  evalFn: FormulaEval,
  u0: number,
  u1: number,
  intervals: number,
  bounds: Bounds2D,
): { ok: true; us: number[]; pts: [number, number][]; arcS: number[]; totalLen: number; totalTurn: number } | { ok: false; error: string } {
  const us = new Array<number>(intervals + 1);
  const pts = new Array<[number, number]>(intervals + 1);
  const arcS = new Array<number>(intervals + 1);
  arcS[0] = 0;
  let totalTurn = 0;
  let prevDir: [number, number] | null = null;
  for (let k = 0; k <= intervals; k++) {
    const u = k === intervals ? u1 : u0 + ((u1 - u0) * k) / intervals;
    us[k] = u;
    const ev = evalFn(u);
    if (!ev.ok) return ev;
    pts[k] = ev.point;
    extendBounds(bounds, ev.point);
    if (k > 0) {
      const dx = pts[k][0] - pts[k - 1][0];
      const dy = pts[k][1] - pts[k - 1][1];
      const l = Math.hypot(dx, dy);
      arcS[k] = arcS[k - 1] + l;
      if (l > 1e-12) {
        const dir: [number, number] = [dx / l, dy / l];
        if (prevDir) {
          const c = Math.max(-1, Math.min(1, prevDir[0] * dir[0] + prevDir[1] * dir[1]));
          totalTurn += Math.acos(c);
        }
        prevDir = dir;
      }
    }
  }
  return { ok: true, us, pts, arcS, totalLen: arcS[intervals], totalTurn };
}

function formulaDerivativeAt(
  evalFn: FormulaEval,
  u: number,
  pAtU: readonly [number, number],
  du: number,
  side: 1 | -1,
): [number, number] | null {
  const h = 1e-5 * du;
  if (!(h > 0)) return null;
  const r1 = evalFn(u + side * h);
  if (!r1.ok) return null;
  const r2 = evalFn(u + side * 2 * h);
  if (!r2.ok) return null;
  const scale = du / (2 * h);
  const dx = side * (-3 * pAtU[0] + 4 * r1.point[0] - r2.point[0]) * scale;
  const dy = side * (-3 * pAtU[1] + 4 * r1.point[1] - r2.point[1]) * scale;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return [dx, dy];
}

function buildCandidateSpline(
  rawUs: readonly number[],
  paramMode: ParamMode,
  allowPeriodicSeam: boolean,
  evalFn: FormulaEval,
  u0: number,
  u1: number,
  refTotalLen: number,
): { ok: true; fit: CandidateFit } | { ok: false; error: string } | { ok: false; reason: string } {
  const fitPoints: [number, number][] = [];
  const fitUs: number[] = [];
  for (let i = 0; i < rawUs.length; i++) {
    const u = rawUs[i];
    const ev = evalFn(u);
    if (!ev.ok) return ev;
    if (i === 0 || i === rawUs.length - 1 || Math.hypot(ev.point[0] - fitPoints[fitPoints.length - 1][0], ev.point[1] - fitPoints[fitPoints.length - 1][1]) > 1e-9) {
      fitPoints.push(ev.point);
      fitUs.push(u);
    }
  }

  // Deduplicate adjacent near-zero chords while keeping parameter values aligned with surviving points.
  const deduped: [number, number][] = [fitPoints[0]];
  const dedupedUs: number[] = [fitUs[0]];
  for (let i = 1; i < fitPoints.length - 1; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(fitPoints[i][0] - prev[0], fitPoints[i][1] - prev[1]) > 1e-7) {
      deduped.push(fitPoints[i]);
      dedupedUs.push(fitUs[i]);
    }
  }
  if (fitPoints.length > 1) {
    deduped.push(fitPoints[fitPoints.length - 1]);
    dedupedUs.push(fitUs[fitUs.length - 1]);
  }
  if (deduped.length < 2) {
    return { ok: false, reason: 'collapsed' };
  }
  if (deduped.length < 4) {
    const extraPts: [number, number][] = [];
    const extraUs: number[] = [];
    const midCount = 4;
    for (let k = 0; k <= midCount; k++) {
      const u = k === midCount ? u1 : u0 + ((u1 - u0) * k) / midCount;
      const ev = evalFn(u);
      if (!ev.ok) return ev;
      if (!extraPts.length || Math.hypot(ev.point[0] - extraPts[extraPts.length - 1][0], ev.point[1] - extraPts[extraPts.length - 1][1]) > 1e-7 || k === midCount) {
        extraPts.push(ev.point);
        extraUs.push(u);
      }
    }
    deduped.splice(0, deduped.length, ...extraPts);
    dedupedUs.splice(0, dedupedUs.length, ...extraUs);
    if (deduped.length < 4) {
      const a = deduped[0];
      const b = deduped[deduped.length - 1];
      const du = u1 - u0;
      deduped.splice(0, deduped.length,
        a,
        [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3],
        [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3],
        b,
      );
      dedupedUs.splice(0, dedupedUs.length, u0, u0 + du / 3, u0 + (2 * du) / 3, u1);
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
  const scale = Math.max(1, Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY), refTotalLen);
  const closureTol = Math.max(1e-5, 1e-6 * scale);
  const endDist = Math.hypot(
    deduped[deduped.length - 1][0] - deduped[0][0],
    deduped[deduped.length - 1][1] - deduped[0][1],
  );
  const naturallyClosed = endDist <= closureTol;
  if (naturallyClosed) {
    deduped[deduped.length - 1] = [deduped[0][0], deduped[0][1]];
  }

  const chords = new Array<number>(deduped.length).fill(0);
  const sqrtChords = new Array<number>(deduped.length).fill(0);
  for (let i = 1; i < deduped.length; i++) {
    const d = Math.hypot(deduped[i][0] - deduped[i - 1][0], deduped[i][1] - deduped[i - 1][1]);
    chords[i] = chords[i - 1] + d;
    sqrtChords[i] = sqrtChords[i - 1] + Math.sqrt(d);
  }
  const chordSum = chords[chords.length - 1];
  if (!(chordSum > MIN_LENGTH_MM)) {
    return { ok: false, reason: 'collapsed' };
  }

  const du = u1 - u0;
  let params: number[];
  if (paramMode === 'u') {
    params = dedupedUs.map((u, i) => (i === 0 ? 0 : i === dedupedUs.length - 1 ? 1 : (u - u0) / du));
  } else if (paramMode === 'centripetal') {
    const total = sqrtChords[sqrtChords.length - 1];
    params = sqrtChords.map((s, i) => (i === sqrtChords.length - 1 ? 1 : s / total));
  } else {
    params = chords.map((s, i) => (i === chords.length - 1 ? 1 : s / chordSum));
  }
  for (let i = 1; i < params.length; i++) {
    if (!(params[i] > params[i - 1] + 1e-12)) {
      return { ok: false, reason: 'degenerate-params' };
    }
  }

  const last = deduped.length - 1;
  let d0: [number, number];
  let d1: [number, number];
  if (paramMode === 'u') {
    const exactD0 = formulaDerivativeAt(evalFn, u0, deduped[0], du, 1);
    const exactD1 = formulaDerivativeAt(evalFn, u1, deduped[last], du, -1);
    const derivLimit = 100 * scale;
    d0 = exactD0 && Math.hypot(exactD0[0], exactD0[1]) <= derivLimit
      ? exactD0
      : secondOrderTangent(deduped[0], deduped[1], deduped[2], params[1] - params[0], params[2] - params[1]);
    d1 = exactD1 && Math.hypot(exactD1[0], exactD1[1]) <= derivLimit
      ? exactD1
      : oneSidedRightTangent(deduped[last - 2], deduped[last - 1], deduped[last], params[last - 1] - params[last - 2], params[last] - params[last - 1]);
    if (allowPeriodicSeam && naturallyClosed) {
      const m0 = Math.hypot(d0[0], d0[1]);
      const m1 = Math.hypot(d1[0], d1[1]);
      if (m0 > 1e-9 && m1 > 1e-9 && (d0[0] * d1[0] + d0[1] * d1[1]) / (m0 * m1) > 0.998) {
        const avg: [number, number] = [0.5 * (d0[0] + d1[0]), 0.5 * (d0[1] + d1[1])];
        d0 = avg;
        d1 = avg;
      }
    }
  } else if (allowPeriodicSeam && naturallyClosed && deduped.length >= 4) {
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
    d1 = oneSidedRightTangent(deduped[last - 2], deduped[last - 1], deduped[last], params[last - 1] - params[last - 2], params[last] - params[last - 1]);
  }

  // Guard stationary zero tangent (keep non-zero unit chord direction times chordSum).
  if (Math.hypot(d0[0], d0[1]) <= 1e-9) {
    const dt = Math.max(params[1], 1e-12);
    d0 = [(deduped[1][0] - deduped[0][0]) / dt, (deduped[1][1] - deduped[0][1]) / dt];
  }
  if (Math.hypot(d1[0], d1[1]) <= 1e-9) {
    const dt = Math.max(1 - params[last - 1], 1e-12);
    d1 = [(deduped[last][0] - deduped[last - 1][0]) / dt, (deduped[last][1] - deduped[last - 1][1]) / dt];
  }

  let curve2: CandidateFit['curve2'];
  try {
    curve2 = interpolateCubicClamped2D(deduped, params, d0, d1);
  } catch {
    return { ok: false, reason: 'singular' };
  }
  for (const [cx, cy] of curve2.controlPoints) {
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || Math.abs(cx) > MAX_COORD_MM || Math.abs(cy) > MAX_COORD_MM) {
      return { ok: false, reason: 'pole-bounds' };
    }
  }

  return {
    ok: true,
    fit: {
      curve2,
      deduped,
      dedupedUs,
      params,
      naturallyClosed,
      minX,
      minY,
      maxX,
      maxY,
      scale,
      sampleCount: rawUs.length,
    },
  };
}

/**
 * Measure two-sided span-local geometric deviation between the fitted cubic B-spline
 * and independent dense formula samples (prime global grid + irrational per-span Gauss nodes).
 */
function verifyCandidateAgainstFormula(
  fit: CandidateFit,
  mode: 'parametric' | 'explicit',
  verifySamples: readonly FormulaPoint[],
  evalFn: FormulaEval,
  u0: number,
  u1: number,
  refBounds: Bounds2D,
): { ok: true; verified: VerifiedCandidate } | { ok: false; error: string } {
  const { curve2, deduped, dedupedUs, params } = fit;
  let maxDev = 0;
  let worstPoint: [number, number] | null = null;
  let verifyIdx = 0;
  while (verifyIdx < verifySamples.length && verifySamples[verifyIdx].u <= dedupedUs[0]) verifyIdx++;

  const spSpan = new Array<[number, number]>(VERIFY_SUBSTEPS + 1);
  for (let i = 0; i < dedupedUs.length - 1; i++) {
    const uA = dedupedUs[i];
    const uB = dedupedUs[i + 1];
    const sA = params[i];
    const sB = params[i + 1];
    let prevMaxX = -Infinity;
    for (let k = 0; k <= VERIFY_SUBSTEPS; k++) {
      const s = k === VERIFY_SUBSTEPS ? sB : sA + ((sB - sA) * k) / VERIFY_SUBSTEPS;
      const pt = k === 0 ? deduped[i] : k === VERIFY_SUBSTEPS ? deduped[i + 1] : evaluateNurbs2(curve2, s);
      spSpan[k] = pt;
      if (mode === 'explicit') {
        // Explicit y = f(x) graphs must advance in +x without looping backwards or leaving [u0, u1].
        const backtrack = prevMaxX - pt[0];
        if (backtrack > maxDev) {
          maxDev = backtrack;
          worstPoint = pt;
        }
        const outOfRange = Math.max(0, u0 - pt[0], pt[0] - u1);
        if (outOfRange > maxDev) {
          maxDev = outOfRange;
          worstPoint = pt;
        }
        if (pt[0] > prevMaxX) prevMaxX = pt[0];
      }
    }

    const refSpan: FormulaPoint[] = [{ u: uA, point: deduped[i] }];
    while (verifyIdx < verifySamples.length && verifySamples[verifyIdx].u < uB) {
      if (verifySamples[verifyIdx].u > uA) refSpan.push(verifySamples[verifyIdx]);
      verifyIdx++;
    }
    for (const g of GL5_UNIT) {
      const gu = uA + (uB - uA) * g;
      if (!(gu > uA && gu < uB)) continue;
      const ev = evalFn(gu);
      if (!ev.ok) return ev;
      extendBounds(refBounds, ev.point);
      refSpan.push({ u: gu, point: ev.point });
    }
    refSpan.push({ u: uB, point: deduped[i + 1] });
    refSpan.sort((a, b) => a.u - b.u);

    // Forward error: ensure every true formula sample is tracked by the fitted NURBS span.
    for (let r = 0; r < refSpan.length; r++) {
      const q = refSpan[r].point;
      let bestSq = Infinity;
      for (let k = 0; k < VERIFY_SUBSTEPS; k++) {
        const d2 = pointToSegDistSq(q[0], q[1], spSpan[k][0], spSpan[k][1], spSpan[k + 1][0], spSpan[k + 1][1]);
        if (d2 < bestSq) bestSq = d2;
      }
      const d = Math.sqrt(bestSq);
      if (d > maxDev) {
        maxDev = d;
        worstPoint = q;
      }
    }

    // Reverse error: ensure the fitted NURBS span does not overshoot or cut chords away from the true formula.
    for (let k = 0; k <= VERIFY_SUBSTEPS; k++) {
      const p = spSpan[k];
      let bestSq = Infinity;
      for (let r = 0; r + 1 < refSpan.length; r++) {
        const d2 = pointToSegDistSq(p[0], p[1], refSpan[r].point[0], refSpan[r].point[1], refSpan[r + 1].point[0], refSpan[r + 1].point[1]);
        if (d2 < bestSq) bestSq = d2;
      }
      const d = Math.sqrt(bestSq);
      if (d > maxDev) {
        maxDev = d;
        worstPoint = p;
      }
    }
  }

  const tolMM = computeAccuracyTolerance(refBounds);
  return { ok: true, verified: { fit, maxDev, tolMM, worstPoint } };
}

function buildAdaptiveUs(
  budgetN: number,
  evalFn: FormulaEval,
  u0: number,
  u1: number,
  refSamples: readonly FormulaPoint[],
  refTotalLen: number,
  tolMM: number,
): number[] | null {
  const seedN = Math.min(budgetN, Math.max(MIN_SAMPLES + 1, Math.min(13, Math.ceil(budgetN / 3))));
  let us = uniformUs(u0, u1, seedN);
  while (us.length < budgetN) {
    const built = buildCandidateSpline(us, 'u', true, evalFn, u0, u1, refTotalLen);
    if (!built.ok) break;
    const { curve2, deduped, dedupedUs, params } = built.fit;
    const spanScore: { idx: number; err: number; splitU: number }[] = [];
    let refIdx = 0;
    while (refIdx < refSamples.length && refSamples[refIdx].u <= dedupedUs[0]) refIdx++;
    const spSpan = new Array<[number, number]>(11);
    for (let i = 0; i < dedupedUs.length - 1; i++) {
      const uA = dedupedUs[i];
      const uB = dedupedUs[i + 1];
      const sA = params[i];
      const sB = params[i + 1];
      for (let k = 0; k <= 10; k++) {
        spSpan[k] = k === 0 ? deduped[i] : k === 10 ? deduped[i + 1] : evaluateNurbs2(curve2, sA + ((sB - sA) * k) / 10);
      }
      let worstErr = 0;
      let worstU = 0.5 * (uA + uB);
      while (refIdx < refSamples.length && refSamples[refIdx].u < uB) {
        const { u, point } = refSamples[refIdx++];
        let bestSq = Infinity;
        for (let k = 0; k < 10; k++) {
          const d2 = pointToSegDistSq(point[0], point[1], spSpan[k][0], spSpan[k][1], spSpan[k + 1][0], spSpan[k + 1][1]);
          if (d2 < bestSq) bestSq = d2;
        }
        const d = Math.sqrt(bestSq);
        if (d > worstErr) {
          worstErr = d;
          worstU = u;
        }
      }
      const midU = 0.5 * (uA + uB);
      const clampedU = Math.max(uA + 0.2 * (uB - uA), Math.min(uB - 0.2 * (uB - uA), worstU));
      spanScore.push({ idx: i, err: worstErr, splitU: worstErr > 0 ? clampedU : midU });
    }
    spanScore.sort((a, b) => b.err - a.err);
    if (!spanScore.length || spanScore[0].err <= 0.25 * tolMM) break;
    const room = budgetN - us.length;
    const addCount = Math.min(room, Math.max(1, Math.ceil(room / 3)));
    const next = [...us];
    for (let k = 0; k < addCount && k < spanScore.length; k++) {
      if (spanScore[k].err <= 0.1 * tolMM && k > 0) break;
      next.push(spanScore[k].splitU);
    }
    next.sort((a, b) => a - b);
    const unique: number[] = [next[0]];
    for (let i = 1; i < next.length; i++) {
      if (next[i] > unique[unique.length - 1] + 1e-12 * Math.max(1, Math.abs(u1 - u0))) {
        unique.push(next[i]);
      }
    }
    if (unique.length <= us.length) break;
    us = unique;
  }
  return us;
}

/** Validate and evaluate an Equation Curve definition into a bounded clamped cubic B-spline and profile segments. */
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

  if (input.samples !== undefined && (!Number.isInteger(input.samples) || input.samples < MIN_SAMPLES || input.samples > MAX_SAMPLES)) {
    return { ok: false, error: `Equation curve samples must be an integer between ${MIN_SAMPLES} and ${MAX_SAMPLES}.` };
  }

  const varName = equationVariableName(input.mode);
  const evalFn: FormulaEval = u => evalAtU(astX, astY, varName, u, parameters);
  const refBounds: Bounds2D = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

  // 1. Dense prime-interval pre-probe and independent coprime verification grid.
  const probe = sampleDenseGrid(evalFn, u0, u1, PROBE_INTERVALS, refBounds);
  if (!probe.ok) return probe;
  const verify = sampleDenseGrid(evalFn, u0, u1, VERIFY_INTERVALS, refBounds);
  if (!verify.ok) return verify;

  const refTotalLen = Math.max(probe.totalLen, verify.totalLen);
  if (!(refTotalLen > MIN_LENGTH_MM)) {
    // Check irrational interior points before concluding zero length in case both prime grids aligned with a high-frequency period.
    const du = u1 - u0;
    let glLen = 0;
    let prevPt = probe.pts[0];
    for (const g of GL5_UNIT) {
      const ev = evalFn(u0 + du * g);
      if (!ev.ok) return ev;
      extendBounds(refBounds, ev.point);
      glLen += Math.hypot(ev.point[0] - prevPt[0], ev.point[1] - prevPt[1]);
      prevPt = ev.point;
    }
    glLen += Math.hypot(probe.pts[probe.pts.length - 1][0] - prevPt[0], probe.pts[probe.pts.length - 1][1] - prevPt[1]);
    if (!(glLen > MIN_LENGTH_MM)) {
      return { ok: false, error: 'Equation curve has zero length; check expressions and variable range.' };
    }
  }

  const verifySamples: FormulaPoint[] = verify.us.map((u, idx) => ({ u, point: verify.pts[idx] }));
  const combinedSamples: FormulaPoint[] = [...verifySamples, ...probe.us.map((u, idx) => ({ u, point: probe.pts[idx] }))]
    .sort((a, b) => a.u - b.u);

  const pickBetter = (current: VerifiedCandidate | null, next: VerifiedCandidate): VerifiedCandidate =>
    !current || next.maxDev < current.maxDev ? next : current;

  const tryCandidate = (
    us: readonly number[],
    paramMode: ParamMode,
    allowPeriodicSeam = true,
  ): { ok: true; verified: VerifiedCandidate } | { ok: false; error?: string; poleBoundsHit?: boolean } => {
    const built = buildCandidateSpline(us, paramMode, allowPeriodicSeam, evalFn, u0, u1, refTotalLen);
    if (!built.ok) {
      if ('error' in built) return { ok: false, error: built.error };
      return { ok: false, poleBoundsHit: built.reason === 'pole-bounds' };
    }
    const check = verifyCandidateAgainstFormula(built.fit, input.mode, verifySamples, evalFn, u0, u1, refBounds);
    if (!check.ok) return { ok: false, error: check.error };
    return { ok: true, verified: check.verified };
  };

  const evaluateAtBudget = (
    budgetN: number,
  ): { best: VerifiedCandidate | null; poleBoundsHit: boolean; error?: string } => {
    let localBest: VerifiedCandidate | null = null;
    let localPoleBoundsHit = false;

    const uUniform = uniformUs(u0, u1, budgetN);
    const first = tryCandidate(uUniform, 'u', true);
    if (!first.ok) {
      if (first.poleBoundsHit) localPoleBoundsHit = true;
      if (first.error) return { best: localBest, poleBoundsHit: localPoleBoundsHit, error: first.error };
    } else {
      localBest = pickBetter(localBest, first.verified);
      if (localBest.maxDev <= localBest.tolMM * 0.25) {
        return { best: localBest, poleBoundsHit: localPoleBoundsHit };
      }
    }

    if (probe.totalLen > MIN_LENGTH_MM) {
      const uArc = arcLengthUs(probe.us, probe.arcS, probe.totalLen, budgetN);
      const second = tryCandidate(uArc, 'chord', true);
      if (!second.ok) {
        if (second.poleBoundsHit) localPoleBoundsHit = true;
        if (second.error) return { best: localBest, poleBoundsHit: localPoleBoundsHit, error: second.error };
      } else {
        localBest = pickBetter(localBest, second.verified);
      }
    }

    const tolNow = computeAccuracyTolerance(refBounds);
    if (!localBest || localBest.maxDev > tolNow) {
      const uAdaptive = buildAdaptiveUs(budgetN, evalFn, u0, u1, combinedSamples, refTotalLen, tolNow);
      if (uAdaptive) {
        for (const mode of ['u', 'centripetal'] as const) {
          const adaptive = tryCandidate(uAdaptive, mode, true);
          if (!adaptive.ok) {
            if (adaptive.poleBoundsHit) localPoleBoundsHit = true;
            if (adaptive.error) return { best: localBest, poleBoundsHit: localPoleBoundsHit, error: adaptive.error };
          } else {
            localBest = pickBetter(localBest, adaptive.verified);
          }
        }
      }
    }

    if (localBest && localBest.fit.naturallyClosed && localBest.maxDev > localBest.tolMM) {
      const nonPeriodic = tryCandidate(uUniform, 'u', false);
      if (!nonPeriodic.ok) {
        if (nonPeriodic.poleBoundsHit) localPoleBoundsHit = true;
        if (nonPeriodic.error) return { best: localBest, poleBoundsHit: localPoleBoundsHit, error: nonPeriodic.error };
      } else {
        localBest = pickBetter(localBest, nonPeriodic.verified);
      }
    }
    return { best: localBest, poleBoundsHit: localPoleBoundsHit };
  };

  const initialN = input.samples !== undefined
    ? Math.min(MAX_INTERP_POINTS, Math.max(MIN_SAMPLES, input.samples))
    : Math.min(48, Math.max(12, Math.ceil(Math.max(probe.totalTurn, verify.totalTurn) / (Math.PI / 10)) + 10));

  const pass1 = evaluateAtBudget(initialN);
  if (pass1.error) return { ok: false, error: pass1.error };
  let best = pass1.best;
  let poleBoundsHit = pass1.poleBoundsHit;

  // When samples are omitted, refine up to MAX_INTERP_POINTS (64 poles) before refusing.
  if (input.samples === undefined && initialN < MAX_INTERP_POINTS && (!best || best.maxDev > best.tolMM)) {
    const pass2 = evaluateAtBudget(MAX_INTERP_POINTS);
    if (pass2.error) return { ok: false, error: pass2.error };
    if (pass2.best) best = pickBetter(best, pass2.best);
    poleBoundsHit ||= pass2.poleBoundsHit;
  }

  if (!best) {
    if (poleBoundsHit) {
      return { ok: false, error: `Fitted B-spline poles exceed ±${MAX_COORD_MM} mm modeling bounds.` };
    }
    const tolMM = computeAccuracyTolerance(refBounds);
    const measured = Math.max(refBounds.maxX - refBounds.minX, refBounds.maxY - refBounds.minY);
    const reportedSamples = input.samples ?? initialN;
    const hint = reportedSamples < MAX_SAMPLES
      ? `Increase samples above ${reportedSamples} (up to ${MAX_SAMPLES}) or narrow the domain range so sample points do not alias.`
      : `Narrow the domain range or split the curve into segments so sample points fit within ${MAX_SAMPLES} samples.`;
    return {
      ok: false,
      code: 'EQUATION_CURVE_ACCURACY',
      error: `[EQUATION_CURVE_ACCURACY] Equation curve aliased onto degenerate sample points at ${reportedSamples} samples. ${hint}`,
      diagnostic: {
        diagnosticCode: 'EQUATION_CURVE_ACCURACY',
        measured,
        limit: tolMM,
        unit: 'mm',
        recoveryHint: hint,
        context: { mode: input.mode, samples: reportedSamples, maxSamples: MAX_SAMPLES },
      },
    };
  }

  if (best.maxDev > best.tolMM) {
    const measuredStr = Number(best.maxDev.toPrecision(4));
    const limitStr = Number(best.tolMM.toPrecision(4));
    const reportedSamples = input.samples ?? best.fit.sampleCount;
    const hint = reportedSamples < MAX_SAMPLES
      ? `Increase samples above ${reportedSamples} (up to ${MAX_SAMPLES}) or narrow the domain range so each oscillation has enough spline spans.`
      : `Narrow the domain range or split the curve into segments so each oscillation fits within ${MAX_SAMPLES} samples.`;
    return {
      ok: false,
      code: 'EQUATION_CURVE_ACCURACY',
      error: `[EQUATION_CURVE_ACCURACY] Equation curve deviation ${measuredStr} mm exceeds ${limitStr} mm tolerance at ${reportedSamples} samples. ${hint}`,
      diagnostic: {
        diagnosticCode: 'EQUATION_CURVE_ACCURACY',
        measured: best.maxDev,
        limit: best.tolMM,
        unit: 'mm',
        ...(best.worstPoint ? { location: [best.worstPoint[0], best.worstPoint[1], 0] as const } : {}),
        recoveryHint: hint,
        context: {
          mode: input.mode,
          samples: reportedSamples,
          maxSamples: MAX_SAMPLES,
        },
      },
    };
  }

  const { curve2, naturallyClosed, scale } = best.fit;
  let { minX, minY, maxX, maxY } = best.fit;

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
