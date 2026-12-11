// Equation Curve sketch shape evaluation, loop lowering, 3D NURBS lifting, and parameter tracking (#1325).
import {
  equationCurveParameters,
  equationCurveToNurbs3D,
  evaluateEquationCurve,
  type Curve,
  type EquationCurveCloseMode,
  type EquationCurveProfileSegment,
  type EquationCurveRangeUnit,
  type EquationCurveResult,
} from '@barocss/cad';
import { dimNumber, type Dim, type LoopSegment, type DocPlane } from '../doc/types';
import { toWorld } from './plane';

export interface EquationCurveShapeFields {
  mode: 'parametric' | 'explicit';
  xExpr?: string;
  yExpr: string;
  tMin?: number;
  tMax?: number;
  xMin?: number;
  xMax?: number;
  rangeUnit?: EquationCurveRangeUnit;
  samples?: number;
  close?: EquationCurveCloseMode;
}

export interface EquationCurveNodeLike {
  profile: 'equation-curve';
  mode: 'parametric' | 'explicit';
  xExpr?: string;
  yExpr: string;
  tMin?: Dim;
  tMax?: Dim;
  xMin?: Dim;
  xMax?: Dim;
  rangeUnit?: EquationCurveRangeUnit;
  samples?: number;
  close?: EquationCurveCloseMode;
}

/** Whether a candidate value is a structurally well-formed Equation Curve sketch shape. */
export function wellFormedEquationCurve(v: unknown): v is { kind: 'equation-curve' } & EquationCurveShapeFields {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  if (s.kind !== 'equation-curve') return false;
  if (s.mode !== 'parametric' && s.mode !== 'explicit') return false;
  if (typeof s.yExpr !== 'string' || !s.yExpr.trim()) return false;
  if (s.mode === 'parametric') {
    if (typeof s.xExpr !== 'string' || !s.xExpr.trim()) return false;
    if (typeof s.tMin !== 'number' || !Number.isFinite(s.tMin) || typeof s.tMax !== 'number' || !Number.isFinite(s.tMax)) return false;
  } else {
    if (typeof s.xMin !== 'number' || !Number.isFinite(s.xMin) || typeof s.xMax !== 'number' || !Number.isFinite(s.xMax)) return false;
  }
  return true;
}

/** Resolve any Dim bounds on an Equation Curve node to numeric inputs for evaluation. */
export function resolveEquationCurveInput(
  src: EquationCurveShapeFields | EquationCurveNodeLike,
  parameters: Readonly<Record<string, number>> = {},
): EquationCurveShapeFields | { error: string } {
  const mode = src.mode;
  const xExpr = mode === 'parametric' ? src.xExpr : undefined;
  if (mode === 'parametric') {
    const tMin = dimNumber(src.tMin, parameters);
    const tMax = dimNumber(src.tMax, parameters);
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return { error: 'Parametric equation curve requires finite tMin and tMax bounds.' };
    return {
      mode,
      xExpr,
      yExpr: src.yExpr,
      tMin,
      tMax,
      ...(src.rangeUnit !== undefined ? { rangeUnit: src.rangeUnit } : {}),
      ...(src.samples !== undefined ? { samples: src.samples } : {}),
      ...(src.close !== undefined ? { close: src.close } : {}),
    };
  }
  const xMin = dimNumber(src.xMin, parameters);
  const xMax = dimNumber(src.xMax, parameters);
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) return { error: 'Explicit equation curve requires finite xMin and xMax bounds.' };
  return {
    mode,
    yExpr: src.yExpr,
    xMin,
    xMax,
    ...(src.rangeUnit !== undefined ? { rangeUnit: src.rangeUnit } : {}),
    ...(src.samples !== undefined ? { samples: src.samples } : {}),
    ...(src.close !== undefined ? { close: src.close } : {}),
  };
}

/** Validate and evaluate a numeric Equation Curve sketch shape (and return its exact cubic B-spline + closure info). */
export function evaluateEquationCurveShape(
  s: EquationCurveShapeFields,
  parameters: Readonly<Record<string, number>> = {},
): { ok: true; result: EquationCurveResult } | { ok: false; error: string } {
  const missing = equationCurveParameters(s, parameters).find(name => !Object.hasOwn(parameters, name));
  if (missing) return { ok: false, error: `Unknown parameter "${missing}" in equation curve formula.` };
  return evaluateEquationCurve(s, parameters);
}

/** Error message if the Equation Curve shape is invalid or open; null when usable as a closed profile. */
export function equationCurveError(
  s: EquationCurveShapeFields,
  parameters: Readonly<Record<string, number>> = {},
): string | null {
  const res = evaluateEquationCurveShape(s, parameters);
  return res.ok ? null : res.error;
}

/** Sample 2D outline points `[x, y]` of an Equation Curve for canvas/snap preview (returns `[]` on error). */
export function equationCurveSamples(
  s: EquationCurveShapeFields,
  parameters: Readonly<Record<string, number>> = {},
): [number, number][] {
  const res = evaluateEquationCurveShape(s, parameters);
  if (!res.ok) return [];
  const { sampledPoints, closedProfile, end, start } = res.result;
  if (!closedProfile) return sampledPoints.map(p => [p[0], p[1]]);
  // Build closed boundary outline including any closing line legs.
  const pts: [number, number][] = sampledPoints.slice(0, -1).map(p => [p[0], p[1]]);
  pts.push([end[0], end[1]]);
  for (const seg of res.result.segments) {
    if (seg.kind === 'line') {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last[0] - seg.start[0], last[1] - seg.start[1]) > 1e-6) {
        pts.push([seg.start[0], seg.start[1]]);
      }
    }
  }
  void start;
  return pts;
}

/** Convert an evaluated Equation Curve result's segments to model `LoopSegment[]`. */
export function equationCurveProfileToLoopSegments(segments: readonly EquationCurveProfileSegment[]): LoopSegment[] {
  return segments.map((s): LoopSegment => s.kind === 'line'
    ? { kind: 'line', start: [s.start[0], s.start[1]] }
    : {
        kind: 'nurbs',
        start: [s.start[0], s.start[1]],
        degree: s.degree,
        knots: [...s.knots],
        controlPoints: s.controlPoints.map(p => [p[0], p[1]]),
        weights: [...s.weights],
      });
}

/** Lift a 2D Equation Curve shape into a 3D NURBS Curve on the sketch plane. */
export function equationCurveTo3D(
  plane: DocPlane | undefined,
  s: EquationCurveShapeFields,
  parameters: Readonly<Record<string, number>> = {},
  id = 'equation_curve',
): Curve {
  const map = plane
    ? (p: readonly [number, number]): [number, number, number] => toWorld(plane, [p[0], p[1]])
    : (p: readonly [number, number]): [number, number, number] => [p[0], p[1], 0];
  return equationCurveToNurbs3D(s, parameters, id, map);
}

/** Signed shoelace area of a sampled Equation Curve closed profile (0 when open or invalid). */
export function equationCurveArea(
  s: EquationCurveShapeFields,
  parameters: Readonly<Record<string, number>> = {},
): number {
  const res = evaluateEquationCurveShape(s, parameters);
  if (!res.ok || !res.result.closedProfile) return 0;
  const pts = equationCurveSamples(s, parameters);
  if (pts.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * a;
}
