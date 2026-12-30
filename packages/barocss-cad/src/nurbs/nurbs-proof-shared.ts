/**
 * Shared internal helpers for `nurbs/` curve/surface proof and source-wide modules (Layer 1).
 */

import { curveDomain, evaluateSurface, validateCurve, validateSurface } from '../core/math.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../core/derivatives.js';
import type { CurveD1Result, SurfaceD1Result } from '../core/derivatives.js';
import type { Curve, Point, Surface } from '../types.js';
import type { CadAstValue } from '../language/source-ast.js';
import type { KindD1Evaluation, SimpleD1State } from '../core/internal-hygiene.js';
import type { CodedCheck, LabelCheck } from '../core/proof-own-helpers.js';

export function sampleCurveBreaksAndMidpoints(curve: Curve): number[] {
  const [min, max] = curveDomain(curve);
  const values = new Set<number>([min, max]);
  const breaks = [...new Set(curve.knots)].filter(k => k >= min && k <= max);
  for (let i = 0; i < breaks.length; i++) {
    values.add(breaks[i]);
    if (i + 1 < breaks.length) {
      const a = breaks[i], b = breaks[i + 1], delta = b - a;
      const mid = Number.isFinite(delta) ? a + delta / 2 : a / 2 + b / 2;
      if (mid > a && mid < b) values.add(mid);
    }
  }
  return [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

export function makeSectionCurveAdmitter(
  record: (value: unknown, fields: string[]) => Record<string, unknown>,
  id: (value: unknown) => string,
  check: LabelCheck,
): (input: unknown) => Curve {
  return (input: unknown): Curve => {
    const data = record(input, ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights']);
    check(data.kind === 'curve', 'original Curve required');
    id(data.id);
    check(typeof data.degree === 'number' && Number.isInteger(data.degree) && data.degree >= 1 && data.degree <= 3, 'section degree1..3 required');
    check(Array.isArray(data.controlPoints) && data.controlPoints.length >= 2 && data.controlPoints.length <= 16, 'section poles2..16 required');
    const curve = data as unknown as Curve;
    validateCurve(curve);
    check(curve.controlPoints.every(p => p.every(n => Math.abs(n) <= 10000)), 'section XYZ coordinates must stay within±10000mm');
    return curve;
  };
}

export function makeSmallSurfaceAdmitter(
  record: (value: unknown, fields: string[]) => Record<string, unknown>,
  id: (value: unknown) => string,
  check: LabelCheck,
): (input: unknown) => Surface {
  return (input: unknown): Surface => {
    const data = record(input, ['kind', 'id', 'degreeU', 'degreeV', 'knotsU', 'knotsV', 'controlPoints', 'weights']);
    check(data.kind === 'surface', 'original Surface required');
    id(data.id);
    check(
      typeof data.degreeU === 'number' && Number.isInteger(data.degreeU) && data.degreeU >= 1 && data.degreeU <= 3
        && typeof data.degreeV === 'number' && Number.isInteger(data.degreeV) && data.degreeV >= 1 && data.degreeV <= 3,
      'original U/V degree1..3 required',
    );
    const surface = data as unknown as Surface;
    validateSurface(surface);
    check(surface.controlPoints.every(row => row.every(p => p.every(n => Math.abs(n) <= 10000))), 'original XYZ coordinates within±10000mm required');
    return surface;
  };
}

export function makeNativeBindingDistance<C>(
  finite: (value: number, code: C, detail: string) => number,
  bindingCode: C,
): (a: Point, b: Point) => number {
  return (a: Point, b: Point): number =>
    finite(Math.hypot(...a.map((value, index) => finite(value - b[index], bindingCode,
      'native binding subtraction overflow'))), bindingCode, 'native binding norm overflow');
}

export function evaluateNativeCurveD1State(curve: Curve, parameter: number): SimpleD1State<CurveD1Result> {
  try {
    return { status: 'evaluated', value: evaluateCurveD1(curve, parameter) };
  } catch (cause) {
    return { status: 'native-refused', reason: (cause instanceof Error ? cause.message : 'native D1 refused').slice(0, 1024) };
  }
}

export function evaluateNativeSurfaceD1State(surface: Surface, u: number, v: number): SimpleD1State<SurfaceD1Result> {
  try {
    return { status: 'evaluated', value: evaluateSurfaceD1(surface, u, v) };
  } catch (cause) {
    return { status: 'native-refused', reason: (cause instanceof Error ? cause.message : 'native combined D1 refused').slice(0, 1024) };
  }
}

export function evaluateCurveD1Kind(curve: Curve, parameter: number): KindD1Evaluation<CurveD1Result> {
  try {
    return { kind: 'evaluated', result: evaluateCurveD1(curve, parameter) };
  } catch (error) {
    return { kind: 'refused', message: (error instanceof Error ? error.message : 'native D1 refused').slice(0, 512) };
  }
}

export function makeFiniteSurfacePointEvaluator<C>(
  native: <T>(action: () => T, detail: string) => T,
  requireValue: CodedCheck<C>,
  nativeCode: C,
): (surface: Surface, u: number, v: number) => Point {
  return (surface: Surface, u: number, v: number): Point => {
    const result = native(() => evaluateSurface(surface, u, v), 'native Surface point evaluation');
    requireValue(result.every(Number.isFinite), nativeCode, 'native Surface point must be finite');
    return result;
  };
}

export function makeSourceUtf8ByteCounter<C>(
  check: CodedCheck<C>,
  budgetCode: C,
): (source: string) => number {
  return (source: string): number => {
    check(source.length <= 262144, budgetCode, 'Source UTF-16 limit exceeded');
    let count = 0;
    for (let i = 0; i < source.length; i++) {
      const code = source.charCodeAt(i), next = source.charCodeAt(i + 1);
      if (code < 128) count++;
      else if (code < 2048) count += 2;
      else if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) { count += 4; i++; }
      else count += 3;
      check(count <= 262144, budgetCode, 'Source UTF-8 limit exceeded');
    }
    return count;
  };
}

export function makeAstArrayItemGetter<C>(
  check: CodedCheck<C>,
  bindingCode: C,
): (value: CadAstValue, index: number) => CadAstValue {
  return (value: CadAstValue, index: number): CadAstValue => {
    check(value.kind === 'array' && Number.isInteger(index) && index >= 0 && index < value.items.length,
      bindingCode, 'Actual numeric AST array path is required');
    return (value as Extract<CadAstValue, { kind: 'array' }>).items[index];
  };
}
